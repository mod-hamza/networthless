import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { apiToken, householdMember, user } from "@/db/schema/identity";
import { hashToken } from "@/lib/crypto";
import type { Context } from "../context";
import { NotFoundError, UnauthenticatedError } from "../errors";
import { isTrusted } from "../auth/ip";
import { assertLoginAllowed, recordLoginAttempt } from "../auth/lockout";
import { requireStepUp } from "../auth/step-up";
import { defineService } from "../service";

export const TOKEN_PREFIX = "nw_";
/** The api_token table has no IP column (schema is frozen), so allowlist entries live in `scopes` as `ip:<addr|cidr>`. */
const IP_PREFIX = "ip:";

const scopeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*|[a-z_]+\.(\*|[a-z_]+))$/, "Scopes look like transaction.read");
const ipSchema = z
  .string()
  .trim()
  .regex(/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$|^[0-9a-fA-F:]+$/, "Enter an IP address or IPv4 CIDR");

export type TokenAuthContext = Context & { scopes: string[]; tokenId: string };

const splitScopes = (stored: string[]) => ({
  scopes: stored.filter((s) => !s.startsWith(IP_PREFIX)),
  ipAllowlist: stored.filter((s) => s.startsWith(IP_PREFIX)).map((s) => s.slice(IP_PREFIX.length)),
});

const view = (r: typeof apiToken.$inferSelect) => ({
  id: r.id,
  name: r.name,
  ...splitScopes(r.scopes),
  expiresAt: r.expiresAt,
  lastUsedAt: r.lastUsedAt,
  revokedAt: r.revokedAt,
  createdAt: r.createdAt,
});

export const createToken = defineService({
  name: "apiToken.create",
  action: "api_token.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1, "Name is required").max(80),
    scopes: z.array(scopeSchema).min(1, "Pick at least one scope").max(50),
    expiresAt: z.coerce.date().optional(),
    ipAllowlist: z.array(ipSchema).max(20).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    requireStepUp(ctx);
    const raw = TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const stored = [...new Set(input.scopes), ...(input.ipAllowlist ?? []).map((i) => IP_PREFIX + i)];
    const [row] = await tx
      .insert(apiToken)
      .values({
        householdId: ctx.householdId,
        userId: ctx.userId,
        name: input.name,
        tokenHash: hashToken(raw),
        scopes: stored,
        expiresAt: input.expiresAt ?? null,
      })
      .returning();
    await record("api_token", row.id, "create", null, view(row));
    return { token: raw, ...view(row) };
  },
});

export const listTokens = defineService({
  name: "apiToken.list",
  action: "api_token.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(apiToken)
      .where(and(eq(apiToken.householdId, ctx.householdId), eq(apiToken.userId, ctx.userId)))
      .orderBy(desc(apiToken.createdAt));
    return rows.map(view);
  },
});

export const revokeToken = defineService({
  name: "apiToken.revoke",
  action: "api_token.revoke",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(apiToken)
      .where(
        and(
          eq(apiToken.id, input.id),
          eq(apiToken.householdId, ctx.householdId),
          eq(apiToken.userId, ctx.userId),
          isNull(apiToken.revokedAt),
        ),
      );
    if (!before) throw new NotFoundError("Token not found");
    const [after] = await tx
      .update(apiToken)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(apiToken.id, before.id), eq(apiToken.householdId, ctx.householdId)))
      .returning();
    await record("api_token", before.id, "update", view(before), view(after));
    return { revoked: true };
  },
});

export const revokeAllTokens = defineService({
  name: "apiToken.revokeAll",
  action: "api_token.revoke",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx, { record }) {
    const rows = await tx
      .update(apiToken)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(eq(apiToken.householdId, ctx.householdId), eq(apiToken.userId, ctx.userId), isNull(apiToken.revokedAt)),
      )
      .returning();
    for (const r of rows) await record("api_token", r.id, "update", null, view(r));
    return { revoked: rows.length };
  },
});

function ipAllowed(ip: string | null, list: string[]): boolean {
  if (list.length === 0) return true;
  return !!ip && isTrusted(ip, list);
}

/**
 * Pre-auth: resolve a raw `nw_...` token to an agent Context. Throws UnauthenticatedError on any
 * failure (unknown, revoked, expired, IP not allowed). Failures feed the shared lockout per IP.
 */
export async function authenticateToken(raw: string, ip: string | null = null): Promise<TokenAuthContext> {
  const key = `token:${ip ?? "unknown"}`;
  await assertLoginAllowed(key, ip);
  const fail = async (): Promise<never> => {
    await recordLoginAttempt(key, ip, false);
    throw new UnauthenticatedError("Invalid token");
  };
  if (!raw || !raw.startsWith(TOKEN_PREFIX) || raw.length > 200) return fail();

  const now = new Date();
  const [row] = await db
    .select({ t: apiToken, role: householdMember.role })
    .from(apiToken)
    .innerJoin(user, and(eq(user.id, apiToken.userId), isNull(user.deletedAt)))
    .innerJoin(
      householdMember,
      and(eq(householdMember.userId, apiToken.userId), eq(householdMember.householdId, apiToken.householdId)),
    )
    .where(
      and(
        eq(apiToken.tokenHash, hashToken(raw)),
        isNull(apiToken.revokedAt),
        or(isNull(apiToken.expiresAt), gt(apiToken.expiresAt, now)),
      ),
    );
  if (!row) return fail();
  const { scopes, ipAllowlist } = splitScopes(row.t.scopes);
  if (!ipAllowed(ip, ipAllowlist)) return fail();

  // Throttled to once a minute so busy agents do not write a row per call.
  if (!row.t.lastUsedAt || now.getTime() - row.t.lastUsedAt.getTime() > 60_000) {
    await db.update(apiToken).set({ lastUsedAt: now }).where(eq(apiToken.id, row.t.id));
    await recordLoginAttempt(key, ip, true);
  }
  return {
    userId: row.t.userId,
    householdId: row.t.householdId,
    // Tokens never carry owner/admin power.
    role: row.role === "viewer" ? "viewer" : "member",
    actor: "agent",
    scopes,
    tokenId: row.t.id,
  };
}
