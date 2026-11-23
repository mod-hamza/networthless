import { randomInt } from "node:crypto";
import { generateSecret, generateURI, verifySync } from "otplib";
import QRCode from "qrcode";
import { and, count, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { user } from "@/db/schema/identity";
import { recoveryCode, totpSecret } from "@/db/schema/ops";
import { decryptString, encrypt, hashToken, verifyPayload } from "@/lib/crypto";
import { ConflictError, NotFoundError, UnauthenticatedError, ValidationError } from "../errors";
import { assertLoginAllowed, recordLoginAttempt } from "../auth/lockout";
import { verifyPassword } from "../auth/password";
import { defineService } from "../service";
import {
  createSession,
  LOGIN_CHALLENGE_PURPOSE,
  logout,
  pickHousehold,
  type NewSession,
  type RequestMeta,
} from "./auth";
import { requireStepUp } from "../auth/step-up";

const ISSUER = "Net Worthless";
const TOTP_PERIOD = 30;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // 32 chars, no l/o

type Exec = Pick<Tx, "select" | "update" | "delete" | "insert">;

/** Lockout key for second-factor and re-auth attempts. Reuses login_attempt (email column holds the key). */
const factorKey = (userId: string) => `2fa:${userId}`;
const totpAad = (userId: string) => `totp:${userId}`;

function generateRecoveryCode(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return s.replace(/(.{4})(?=.)/g, "$1-");
}

const normRecovery = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");
const hashRecovery = (c: string) => hashToken(normRecovery(c));

async function replaceRecoveryCodes(exec: Exec, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await exec.delete(recoveryCode).where(eq(recoveryCode.userId, userId));
  await exec.insert(recoveryCode).values(codes.map((c) => ({ userId, codeHash: hashRecovery(c) })));
  return codes;
}

/** Check a TOTP code against a stored secret. Returns the accepted time step or null. */
function checkTotp(secret: string, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const epoch = Math.floor(nowMs / 1000);
  const r = verifySync({ secret, token: code, epoch, epochTolerance: TOTP_PERIOD, period: TOTP_PERIOD });
  if (!r.valid) return null;
  return Math.floor(epoch / TOTP_PERIOD) + r.delta;
}

type FactorInput = { code?: string; recoveryCode?: string };

/** Verify a TOTP code (replay-protected) or a recovery code (single use). No lockout handling here. */
async function verifyFactorRaw(exec: Exec, userId: string, input: FactorInput, nowMs = Date.now()): Promise<boolean> {
  const raw = (input.code ?? "").replace(/\s/g, "");
  const rec = input.recoveryCode ?? (raw && !/^\d{6}$/.test(raw) ? raw : "");
  if (rec) {
    const used = await exec
      .update(recoveryCode)
      .set({ usedAt: new Date() })
      .where(and(eq(recoveryCode.userId, userId), eq(recoveryCode.codeHash, hashRecovery(rec)), isNull(recoveryCode.usedAt)))
      .returning({ id: recoveryCode.id });
    return used.length > 0;
  }
  if (!raw) return false;
  const [row] = await exec
    .select()
    .from(totpSecret)
    .where(and(eq(totpSecret.userId, userId), isNotNull(totpSecret.confirmedAt)));
  if (!row) return false;
  const step = checkTotp(decryptString(row.encryptedSecret, totpAad(userId)), raw, nowMs);
  if (step === null) return false;
  // Replay protection: a step is accepted only once, and never older than the last accepted one.
  const claimed = await exec
    .update(totpSecret)
    .set({ lastUsedStep: step })
    .where(and(eq(totpSecret.id, row.id), sqlStepNewer(step)))
    .returning({ id: totpSecret.id });
  return claimed.length > 0;
}

function sqlStepNewer(step: number) {
  return or(isNull(totpSecret.lastUsedStep), lt(totpSecret.lastUsedStep, step));
}

async function totpEnabled(exec: Exec, userId: string): Promise<boolean> {
  const [r] = await exec
    .select({ id: totpSecret.id })
    .from(totpSecret)
    .where(and(eq(totpSecret.userId, userId), isNotNull(totpSecret.confirmedAt)));
  return !!r;
}

/**
 * Re-authentication check shared by step-up, disable and login 2FA.
 * Applies the existing lockout (per user key + per IP) and logs failures.
 */
export async function checkCredentials(
  exec: Exec,
  userId: string,
  input: FactorInput & { password?: string },
  opts: { password: boolean; factor: "required" | "if-enabled" },
  ip: string | null = null,
): Promise<void> {
  const key = factorKey(userId);
  await assertLoginAllowed(key, ip);
  const fail = async () => {
    await recordLoginAttempt(key, ip, false);
    throw new ValidationError(opts.password ? "Wrong password or code" : "Wrong code");
  };

  if (opts.password) {
    const [u] = await exec.select({ hash: user.passwordHash }).from(user).where(and(eq(user.id, userId), isNull(user.deletedAt)));
    if (!u || !input.password || !(await verifyPassword(u.hash, input.password))) return fail();
  }
  const needFactor = opts.factor === "required" || (await totpEnabled(exec, userId));
  if (needFactor && !(await verifyFactorRaw(exec, userId, input))) return fail();
  await recordLoginAttempt(key, ip, true);
}

// ---------------------------------------------------------------- enrollment

export const getSecurityStatus = defineService({
  name: "security.status",
  action: "totp.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const [row] = await tx.select().from(totpSecret).where(eq(totpSecret.userId, ctx.userId));
    const [rc] = await tx
      .select({ n: count() })
      .from(recoveryCode)
      .where(and(eq(recoveryCode.userId, ctx.userId), isNull(recoveryCode.usedAt)));
    return {
      totpEnabled: !!row?.confirmedAt,
      enrollmentPending: !!row && !row.confirmedAt,
      recoveryCodesRemaining: row?.confirmedAt ? (rc?.n ?? 0) : 0,
    };
  },
});

export const beginTotpEnroll = defineService({
  name: "security.beginTotpEnroll",
  action: "totp.enroll",
  input: z.object({}),
  write: false, // acts on the caller's own account
  async handler(ctx, _input, tx) {
    const [u] = await tx.select({ email: user.email }).from(user).where(eq(user.id, ctx.userId));
    if (!u) throw new NotFoundError("User not found");
    if (await totpEnabled(tx, ctx.userId)) throw new ConflictError("Two-factor authentication is already on");
    const secret = generateSecret();
    await tx.delete(totpSecret).where(and(eq(totpSecret.userId, ctx.userId), isNull(totpSecret.confirmedAt)));
    await tx.insert(totpSecret).values({ userId: ctx.userId, encryptedSecret: encrypt(secret, totpAad(ctx.userId)) });
    const otpauthUrl = generateURI({ issuer: ISSUER, label: u.email, secret, period: TOTP_PERIOD });
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 224 });
    return { otpauthUrl, qrDataUrl, secret };
  },
});

export const confirmTotp = defineService({
  name: "security.confirmTotp",
  action: "totp.enroll",
  input: z.object({ code: z.string().trim().min(1).max(16) }),
  write: false,
  async handler(ctx, input, tx) {
    const key = factorKey(ctx.userId);
    await assertLoginAllowed(key, null);
    const [row] = await tx
      .select()
      .from(totpSecret)
      .where(and(eq(totpSecret.userId, ctx.userId), isNull(totpSecret.confirmedAt)));
    if (!row) throw new NotFoundError("Start enrollment first");
    const step = checkTotp(decryptString(row.encryptedSecret, totpAad(ctx.userId)), input.code.replace(/\s/g, ""), Date.now());
    if (step === null) {
      await recordLoginAttempt(key, null, false);
      throw new ValidationError("That code is not right. Check the clock on your phone and try again.");
    }
    await tx.update(totpSecret).set({ confirmedAt: new Date(), lastUsedStep: step }).where(eq(totpSecret.id, row.id));
    const codes = await replaceRecoveryCodes(tx, ctx.userId);
    await recordLoginAttempt(key, null, true);
    return { recoveryCodes: codes };
  },
});

export const disableTotp = defineService({
  name: "security.disableTotp",
  action: "totp.disable",
  input: z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(1).max(32) }),
  write: false,
  async handler(ctx, input, tx) {
    if (!(await totpEnabled(tx, ctx.userId))) throw new ConflictError("Two-factor authentication is not on");
    await checkCredentials(tx, ctx.userId, { password: input.password, code: input.code }, { password: true, factor: "required" });
    await tx.delete(totpSecret).where(eq(totpSecret.userId, ctx.userId));
    await tx.delete(recoveryCode).where(eq(recoveryCode.userId, ctx.userId));
    return { disabled: true };
  },
});

export const regenerateRecoveryCodes = defineService({
  name: "security.regenerateRecoveryCodes",
  action: "totp.recovery",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    requireStepUp(ctx);
    if (!(await totpEnabled(tx, ctx.userId))) throw new ConflictError("Two-factor authentication is not on");
    return { recoveryCodes: await replaceRecoveryCodes(tx, ctx.userId) };
  },
});

// ---------------------------------------------------------------- login step 2

const login2faInput = z
  .object({
    challengeToken: z.string().min(1).max(2000),
    code: z.string().trim().max(32).optional(),
    recoveryCode: z.string().trim().max(32).optional(),
  })
  .refine((v) => !!(v.code || v.recoveryCode), { message: "Enter your code" });

/**
 * Pre-auth second login step. Takes the challenge from `loginPassword` plus a TOTP or recovery code,
 * rate limited through the lockout tables. Creates the session.
 */
export async function verifyLogin2fa(
  rawInput: z.input<typeof login2faInput>,
  meta: RequestMeta = {},
  currentToken?: string | null,
): Promise<NewSession> {
  const parsed = login2faInput.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Enter your code");
  const { challengeToken, code, recoveryCode: rc } = parsed.data;
  const claims = verifyPayload<{ userId: string }>(LOGIN_CHALLENGE_PURPOSE, challengeToken);
  if (!claims?.userId) throw new UnauthenticatedError("Your sign-in expired. Start again.");
  const ip = meta.ip ?? null;

  await db.transaction(async (tx) => {
    await checkCredentials(tx, claims.userId, { code, recoveryCode: rc }, { password: false, factor: "required" }, ip);
  });
  const householdId = await pickHousehold(claims.userId);
  if (currentToken) await logout(currentToken);
  return createSession(claims.userId, householdId, meta);
}
