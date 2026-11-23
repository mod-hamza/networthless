import { eq } from "drizzle-orm";
import { generateSync } from "otplib";
import { beforeEach, describe, expect, it } from "vitest";
import { clearAttempts, db, makeUser, PASSWORD } from "./helpers";
import { apiToken } from "@/db/schema/identity";
import { totpSecret } from "@/db/schema/ops";
import { decryptString } from "@/lib/crypto";
import { AppError, NotFoundError, RateLimitedError, UnauthenticatedError } from "@/server/errors";
import { requireStepUp, stepUp, STEP_UP_TTL_MS } from "@/server/auth/step-up";
import { authenticateToken, createToken, listTokens, revokeAllTokens, revokeToken } from "@/server/services/api-tokens";
import { loginPassword, resolveSession } from "@/server/services/auth";
import {
  beginTotpEnroll,
  confirmTotp,
  disableTotp,
  getSecurityStatus,
  regenerateRecoveryCodes,
  verifyLogin2fa,
} from "@/server/services/security";

beforeEach(async () => {
  await clearAttempts();
});

type U = Awaited<ReturnType<typeof makeUser>>;

async function secretFor(userId: string) {
  const [row] = await db.select().from(totpSecret).where(eq(totpSecret.userId, userId));
  return decryptString(row.encryptedSecret, `totp:${userId}`);
}

/** Current code, after clearing replay state so tests can log in several times within one 30s step. */
async function nextCode(secret: string, userId: string) {
  await db.update(totpSecret).set({ lastUsedStep: null }).where(eq(totpSecret.userId, userId));
  return generateSync({ secret });
}

async function enable2fa(u: U) {
  const enroll = await beginTotpEnroll(u.ctx, {});
  expect(enroll.otpauthUrl.startsWith("otpauth://totp/")).toBe(true);
  expect(enroll.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
  const secret = await secretFor(u.ctx.userId);
  expect(secret).toBe(enroll.secret);
  // Current step is consumed by confirm; later codes use the next step (inside the +-1 window).
  const { recoveryCodes } = await confirmTotp(u.ctx, { code: generateSync({ secret }) });
  return { secret, recoveryCodes };
}

const ctxOf = async (u: U) => (await resolveSession(u.token))!;

describe("totp enrollment", () => {
  it("stores the secret encrypted, activates on a valid code, returns 10 hashed recovery codes", async () => {
    const u = await makeUser();
    expect(await getSecurityStatus(u.ctx, {})).toMatchObject({ totpEnabled: false });
    const enroll = await beginTotpEnroll(u.ctx, {});
    const [row] = await db.select().from(totpSecret).where(eq(totpSecret.userId, u.ctx.userId));
    expect(row.confirmedAt).toBeNull();
    expect(Buffer.from(row.encryptedSecret).includes(Buffer.from(enroll.secret))).toBe(false);

    await expect(confirmTotp(u.ctx, { code: "000000" })).rejects.toBeInstanceOf(AppError);
    const { recoveryCodes } = await confirmTotp(u.ctx, { code: generateSync({ secret: enroll.secret }) });
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(await getSecurityStatus(u.ctx, {})).toMatchObject({ totpEnabled: true, recoveryCodesRemaining: 10 });
    await expect(beginTotpEnroll(u.ctx, {})).rejects.toThrow(/already on/);
  });
});

describe("login with 2fa", () => {
  it("password step returns a challenge; code step creates the session; replay and bad codes fail", async () => {
    const u = await makeUser();
    const { secret, recoveryCodes } = await enable2fa(u);

    const r = await loginPassword({ email: u.email, password: PASSWORD });
    expect("needs2fa" in r).toBe(true);
    if (!("needs2fa" in r)) return;

    await expect(verifyLogin2fa({ challengeToken: r.challengeToken, code: "123456" })).rejects.toBeInstanceOf(AppError);
    await expect(verifyLogin2fa({ challengeToken: "garbage", code: "123456" })).rejects.toBeInstanceOf(UnauthenticatedError);

    const code = await nextCode(secret, u.ctx.userId);
    const s = await verifyLogin2fa({ challengeToken: r.challengeToken, code });
    expect((await resolveSession(s.token))?.userId).toBe(u.ctx.userId);
    // same code again = replay
    await expect(verifyLogin2fa({ challengeToken: r.challengeToken, code })).rejects.toBeInstanceOf(AppError);

    // recovery code works once
    const rc = recoveryCodes[0];
    const s2 = await verifyLogin2fa({ challengeToken: r.challengeToken, recoveryCode: rc });
    expect(s2.token).toBeTruthy();
    await expect(verifyLogin2fa({ challengeToken: r.challengeToken, recoveryCode: rc })).rejects.toBeInstanceOf(AppError);
    expect(await getSecurityStatus(u.ctx, {})).toMatchObject({ recoveryCodesRemaining: 9 });
  });

  it("locks out after repeated wrong codes", async () => {
    const u = await makeUser();
    await enable2fa(u);
    const r = await loginPassword({ email: u.email, password: PASSWORD });
    if (!("needs2fa" in r)) throw new Error("expected challenge");
    for (let i = 0; i < 5; i++) {
      await expect(verifyLogin2fa({ challengeToken: r.challengeToken, code: "000000" })).rejects.toBeInstanceOf(AppError);
    }
    await expect(verifyLogin2fa({ challengeToken: r.challengeToken, code: "000000" })).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe("step-up", () => {
  it("is required, expires after 10 minutes, and needs the right password", async () => {
    const u = await makeUser();
    const ctx = await ctxOf(u);
    expect(() => requireStepUp(ctx)).toThrow(expect.objectContaining({ code: "step_up_required", status: 403 }));
    await expect(stepUp(ctx, { password: "wrong password here" })).rejects.toBeInstanceOf(AppError);
    expect(() => requireStepUp(ctx)).toThrow();
    await stepUp(ctx, { password: PASSWORD });
    expect(() => requireStepUp(ctx)).not.toThrow();
    expect(() => requireStepUp(ctx, Date.now() + STEP_UP_TTL_MS + 1000)).toThrow();
    // not shared across sessions
    const other = await ctxOf(await makeUser());
    expect(() => requireStepUp(other)).toThrow();
  });

  it("gates recovery code regeneration; disable needs password and code", async () => {
    const u = await makeUser();
    const { secret } = await enable2fa(u);
    const ctx = await ctxOf(u);
    await expect(regenerateRecoveryCodes(ctx, {})).rejects.toMatchObject({ code: "step_up_required" });
    await stepUp(ctx, { password: PASSWORD, code: await nextCode(secret, ctx.userId) });
    const { recoveryCodes } = await regenerateRecoveryCodes(ctx, {});
    expect(recoveryCodes).toHaveLength(10);

    await expect(disableTotp(ctx, { password: "nope nope nope", code: await nextCode(secret, ctx.userId) })).rejects.toBeInstanceOf(AppError);
    await disableTotp(ctx, { password: PASSWORD, code: await nextCode(secret, ctx.userId) });
    expect(await getSecurityStatus(ctx, {})).toMatchObject({ totpEnabled: false });
    const r = await loginPassword({ email: u.email, password: PASSWORD });
    expect("token" in r).toBe(true);
  });
});

describe("api tokens", () => {
  it("requires step-up, returns plaintext once, stores only a hash, authenticates as agent", async () => {
    const u = await makeUser();
    const ctx = await ctxOf(u);
    await expect(createToken(ctx, { name: "t", scopes: ["transaction.read"] })).rejects.toMatchObject({ code: "step_up_required" });
    await stepUp(ctx, { password: PASSWORD });

    const t = await createToken(ctx, { name: "mcp", scopes: ["transaction.read"] });
    expect(t.token.startsWith("nw_")).toBe(true);
    const [row] = await db.select().from(apiToken).where(eq(apiToken.id, t.id));
    expect(row.tokenHash).not.toContain(t.token);
    expect(JSON.stringify(row)).not.toContain(t.token);

    const listed = await listTokens(ctx, {});
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(t.token);
    expect(listed[0]).not.toHaveProperty("tokenHash");

    const a = await authenticateToken(t.token, "1.2.3.4");
    expect(a).toMatchObject({ actor: "agent", userId: ctx.userId, householdId: ctx.householdId, scopes: ["transaction.read"] });
    const [after] = await db.select().from(apiToken).where(eq(apiToken.id, t.id));
    expect(after.lastUsedAt).not.toBeNull();

    await expect(authenticateToken("nw_nonsense", "1.2.3.4")).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("rejects expired, revoked and disallowed-IP tokens", async () => {
    const ctx = await ctxOf(await makeUser());
    await stepUp(ctx, { password: PASSWORD });

    const ip = await createToken(ctx, { name: "ip", scopes: ["a.read"], ipAllowlist: ["10.0.0.0/24"] });
    expect((await authenticateToken(ip.token, "10.0.0.7")).scopes).toEqual(["a.read"]);
    await expect(authenticateToken(ip.token, "10.0.1.7")).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(authenticateToken(ip.token, null)).rejects.toBeInstanceOf(UnauthenticatedError);

    const exp = await createToken(ctx, { name: "exp", scopes: ["a.read"], expiresAt: new Date(Date.now() + 60_000) });
    await db.update(apiToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiToken.id, exp.id));
    await expect(authenticateToken(exp.token, "9.9.9.9")).rejects.toBeInstanceOf(UnauthenticatedError);

    await clearAttempts();
    const rev = await createToken(ctx, { name: "rev", scopes: ["a.read"] });
    await authenticateToken(rev.token, "9.9.9.9");
    await revokeToken(ctx, { id: rev.id });
    await expect(authenticateToken(rev.token, "9.9.9.9")).rejects.toBeInstanceOf(UnauthenticatedError);

    await clearAttempts();
    const all = await createToken(ctx, { name: "all", scopes: ["a.read"] });
    expect((await revokeAllTokens(ctx, {})).revoked).toBeGreaterThanOrEqual(1);
    await expect(authenticateToken(all.token, "8.8.8.8")).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("is tenant isolated", async () => {
    const a = await ctxOf(await makeUser());
    const b = await ctxOf(await makeUser());
    await stepUp(a, { password: PASSWORD });
    const t = await createToken(a, { name: "a-token", scopes: ["a.read"] });
    expect(await listTokens(b, {})).toHaveLength(0);
    await expect(revokeToken(b, { id: t.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(authenticateToken(t.token)).resolves.toMatchObject({ householdId: a.householdId });
  });
});
