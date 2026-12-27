import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { household, householdMember, session, user } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { totpSecret } from "@/db/schema/ops";
import { signPayload } from "@/lib/crypto";
import { isValidTimezone } from "@/lib/dates";
import type { Context } from "../context";
import { ConflictError, ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "../errors";
import { dummyVerify, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "../auth/password";
import { assertLoginAllowed, clearFailures, recordLoginAttempt } from "../auth/lockout";
import { defineService } from "../service";

export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export type RequestMeta = { ip?: string | null; userAgent?: string | null };
export type NewSession = { token: string; expiresAt: Date; userId: string; householdId: string };

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const normEmail = (e: string) => e.trim().toLowerCase();

const registerInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
    .max(256),
  baseCurrency: z.string().length(3).toUpperCase().default("USD"),
  timezone: z.string().default("UTC"),
});

export async function createSession(userId: string, householdId: string, meta: RequestMeta): Promise<NewSession> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(session).values({
    userId,
    householdId,
    tokenHash: hashToken(token),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 256) ?? null,
    expiresAt,
  });
  return { token, expiresAt, userId, householdId };
}

/** Pre-auth: creates user + household + owner membership + first session. Not a defineService (no Context yet). */
export async function register(rawInput: z.input<typeof registerInput>, meta: RequestMeta = {}): Promise<NewSession> {
  const parsed = registerInput.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid input", parsed.error.issues);
  const input = parsed.data;
  if (!isValidTimezone(input.timezone)) input.timezone = "UTC";

  const [cur] = await db.select().from(currency).where(eq(currency.code, input.baseCurrency));
  if (!cur) throw new ValidationError("Unknown currency");

  const passwordHash = await hashPassword(input.password);
  const result = await db.transaction(async (tx) => {
    // Closed after the first user unless explicitly opened: a fresh server must not take sign-ups from strangers.
    if (process.env.ALLOW_REGISTRATION !== "true") {
      const [any] = await tx.select({ id: user.id }).from(user).limit(1);
      if (any) throw new ForbiddenError("Registration is closed");
    }
    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, input.email));
    if (existing) throw new ConflictError("That email is already registered");
    const [u] = await tx.insert(user).values({ email: input.email, passwordHash, name: input.name }).returning();
    const [h] = await tx
      .insert(household)
      .values({ name: `${input.name}'s household`, baseCurrency: input.baseCurrency, timezone: input.timezone })
      .returning();
    await tx.insert(householdMember).values({ householdId: h.id, userId: u.id, role: "owner" });
    return { userId: u.id, householdId: h.id };
  });
  return createSession(result.userId, result.householdId, meta);
}

const loginInput = z.object({ email: z.string().trim().toLowerCase().max(320), password: z.string().min(1).max(256) });

export const LOGIN_CHALLENGE_PURPOSE = "login2fa";
export const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export type LoginChallenge = { needs2fa: true; challengeToken: string };

/** First household this user belongs to (v1 has exactly one). */
export async function pickHousehold(userId: string): Promise<string> {
  const [m] = await db
    .select({ householdId: householdMember.householdId })
    .from(householdMember)
    .innerJoin(household, eq(household.id, householdMember.householdId))
    .where(and(eq(householdMember.userId, userId), isNull(household.deletedAt)))
    .orderBy(householdMember.createdAt)
    .limit(1);
  if (!m) throw new ForbiddenError("This account has no household");
  return m.householdId;
}

/**
 * Pre-auth password step. Rate limited + progressive lockout per email and per IP.
 * Returns a session, or a short-lived signed challenge when the user has TOTP 2FA enabled
 * (finish with `verifyLogin2fa` in security.ts).
 * `currentToken`: an existing session cookie to revoke (session rotation).
 */
export async function loginPassword(
  rawInput: z.input<typeof loginInput>,
  meta: RequestMeta = {},
  currentToken?: string | null,
): Promise<NewSession | LoginChallenge> {
  const parsed = loginInput.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError("Enter your email and password");
  const { email, password } = parsed.data;
  const ip = meta.ip ?? null;

  await assertLoginAllowed(email, ip);

  const [u] = await db.select().from(user).where(and(eq(user.email, email), isNull(user.deletedAt)));
  const ok = u ? await verifyPassword(u.passwordHash, password) : (await dummyVerify(password), false);
  if (!u || !ok) {
    await recordLoginAttempt(email, ip, false);
    throw new UnauthenticatedError("Wrong email or password");
  }

  const householdId = await pickHousehold(u.id);

  await recordLoginAttempt(email, ip, true);

  const [totp] = await db
    .select({ id: totpSecret.id })
    .from(totpSecret)
    .where(and(eq(totpSecret.userId, u.id), isNotNull(totpSecret.confirmedAt)));
  if (totp) {
    return {
      needs2fa: true,
      challengeToken: signPayload(LOGIN_CHALLENGE_PURPOSE, { userId: u.id }, LOGIN_CHALLENGE_TTL_MS),
    };
  }

  if (currentToken) await logout(currentToken);
  return createSession(u.id, householdId, meta);
}

/** Password-only login. Throws when the account has 2FA enabled; use `loginPassword` + `verifyLogin2fa` for that. */
export async function login(
  rawInput: z.input<typeof loginInput>,
  meta: RequestMeta = {},
  currentToken?: string | null,
): Promise<NewSession> {
  const r = await loginPassword(rawInput, meta, currentToken);
  if ("needs2fa" in r) throw new UnauthenticatedError("Two-factor code required");
  return r;
}

export async function logout(token: string): Promise<void> {
  await db
    .update(session)
    .set({ revokedAt: new Date() })
    .where(and(eq(session.tokenHash, hashToken(token)), isNull(session.revokedAt)));
}

/** Resolve a cookie token to a Context, or null when missing/expired/revoked/removed from household. */
export async function resolveSession(token: string | null | undefined): Promise<(Context & { sessionId: string }) | null> {
  if (!token) return null;
  const now = new Date();
  const [row] = await db
    .select({
      sessionId: session.id,
      userId: session.userId,
      householdId: session.householdId,
      lastUsedAt: session.lastUsedAt,
      role: householdMember.role,
    })
    .from(session)
    .innerJoin(user, and(eq(user.id, session.userId), isNull(user.deletedAt)))
    .innerJoin(household, and(eq(household.id, session.householdId), isNull(household.deletedAt)))
    .innerJoin(
      householdMember,
      and(eq(householdMember.userId, session.userId), eq(householdMember.householdId, session.householdId)),
    )
    .where(and(eq(session.tokenHash, hashToken(token)), isNull(session.revokedAt), gt(session.expiresAt, now)));
  if (!row) return null;
  if (now.getTime() - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(session)
      .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(session.id, row.sessionId));
  }
  return { userId: row.userId, householdId: row.householdId, role: row.role, actor: "user", sessionId: row.sessionId };
}

export const logoutAll = defineService({
  name: "auth.logoutAll",
  action: "session.revoke",
  input: z.object({}),
  write: false, // acts on the caller's own sessions; viewers may sign out
  async handler(ctx, _input, tx) {
    const rows = await tx
      .update(session)
      .set({ revokedAt: new Date() })
      .where(and(eq(session.userId, ctx.userId), isNull(session.revokedAt)))
      .returning({ id: session.id });
    return { revoked: rows.length };
  },
});

export const listSessions = defineService({
  name: "auth.listSessions",
  action: "session.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    return tx
      .select({
        id: session.id,
        ip: session.ip,
        userAgent: session.userAgent,
        createdAt: session.createdAt,
        lastUsedAt: session.lastUsedAt,
        expiresAt: session.expiresAt,
      })
      .from(session)
      .where(
        and(
          eq(session.userId, ctx.userId),
          eq(session.householdId, ctx.householdId),
          isNull(session.revokedAt),
          gt(session.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(session.lastUsedAt));
  },
});

export const revokeSession = defineService({
  name: "auth.revokeSession",
  action: "session.revoke",
  input: z.object({ sessionId: z.uuid() }),
  write: false,
  async handler(ctx, input, tx) {
    const rows = await tx
      .update(session)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(session.id, input.sessionId),
          eq(session.userId, ctx.userId),
          eq(session.householdId, ctx.householdId),
          isNull(session.revokedAt),
        ),
      )
      .returning({ id: session.id });
    if (rows.length === 0) throw new NotFoundError("Session not found");
    return { revoked: true };
  },
});

/** CLI helpers (no Context). */
export async function adminResetPassword(emailRaw: string, newPassword: string) {
  const email = normEmail(emailRaw);
  if (newPassword.length < MIN_PASSWORD_LENGTH) throw new ValidationError("Password too short");
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (!u) throw new NotFoundError("No such user");
  await db.update(user).set({ passwordHash: await hashPassword(newPassword) }).where(eq(user.id, u.id));
  await db.update(session).set({ revokedAt: new Date() }).where(and(eq(session.userId, u.id), isNull(session.revokedAt)));
  await clearFailures(email);
}

export async function adminUnlock(emailRaw: string) {
  await clearFailures(normEmail(emailRaw));
}
