import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { clearAttempts, db, makeUser, PASSWORD, uniqueEmail } from "./helpers";
import { currency } from "@/db/schema/money";
import { session } from "@/db/schema/identity";
import { ConflictError, ForbiddenError, RateLimitedError, UnauthenticatedError, ValidationError } from "@/server/errors";
import {
  adminResetPassword,
  adminUnlock,
  listSessions,
  login,
  logout,
  logoutAll,
  register,
  resolveSession,
} from "@/server/services/auth";

beforeEach(async () => {
  await clearAttempts();
});

describe("migrations + seed", () => {
  it("seeds currencies with correct decimals", async () => {
    const rows = await db.select().from(currency);
    const by = Object.fromEntries(rows.map((r) => [r.code, r.decimals]));
    expect(by).toMatchObject({ AED: 2, JPY: 0, BHD: 3, USD: 2, EUR: 2, GBP: 2, INR: 2, SAR: 2 });
    expect(rows.length).toBeGreaterThanOrEqual(30);
  });
});

describe("register / login / logout", () => {
  it("registers user + household + owner and resolves the session", async () => {
    const { ctx } = await makeUser({ baseCurrency: "AED", timezone: "Asia/Dubai" });
    expect(ctx.role).toBe("owner");
    expect(ctx.actor).toBe("user");
  });

  it("rejects duplicate email, short password, unknown currency", async () => {
    const { email } = await makeUser();
    await expect(register({ name: "x", email, password: PASSWORD })).rejects.toBeInstanceOf(ConflictError);
    await expect(register({ name: "x", email: uniqueEmail(), password: "short" })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      register({ name: "x", email: uniqueEmail(), password: PASSWORD, baseCurrency: "ZZZ" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("login works, wrong password fails with the same error as unknown email", async () => {
    const { email } = await makeUser();
    const ok = await login({ email: email.toUpperCase(), password: PASSWORD });
    expect(await resolveSession(ok.token)).not.toBeNull();
    await expect(login({ email, password: "wrong password!!" })).rejects.toThrow("Wrong email or password");
    await expect(login({ email: uniqueEmail("ghost"), password: "wrong password!!" })).rejects.toThrow(
      "Wrong email or password",
    );
  });

  it("rotates: logging in with an existing token revokes it", async () => {
    const { email, token } = await makeUser();
    const next = await login({ email, password: PASSWORD }, {}, token);
    expect(await resolveSession(token)).toBeNull();
    expect(next.token).not.toBe(token);
    expect(await resolveSession(next.token)).not.toBeNull();
  });

  it("logout revokes; logoutAll revokes every session; list shows only live ones", async () => {
    const { email, ctx, token } = await makeUser();
    const s2 = await login({ email, password: PASSWORD });
    expect(await listSessions(ctx, {})).toHaveLength(2);
    await logout(token);
    expect(await resolveSession(token)).toBeNull();
    expect(await listSessions(ctx, {})).toHaveLength(1);
    const r = await logoutAll(ctx, {});
    expect(r.revoked).toBe(1);
    expect(await resolveSession(s2.token)).toBeNull();
  });

  it("expired sessions do not resolve", async () => {
    const { token, ctx } = await makeUser();
    await db.update(session).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(session.id, ctx.sessionId));
    expect(await resolveSession(token)).toBeNull();
  });

  it("stores only a hash of the token", async () => {
    const { token, ctx } = await makeUser();
    const [row] = await db.select().from(session).where(eq(session.id, ctx.sessionId));
    expect(row.tokenHash).not.toBe(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("lockout", () => {
  it("locks an email after repeated failures, even with the right password; CLI unlock clears it", async () => {
    const { email } = await makeUser();
    for (let i = 0; i < 5; i++) {
      await expect(login({ email, password: "nope nope nope" })).rejects.toBeInstanceOf(UnauthenticatedError);
    }
    const err = await login({ email, password: PASSWORD }).catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterSeconds).toBeGreaterThan(0);

    await adminUnlock(email);
    expect(await login({ email, password: PASSWORD })).toBeTruthy();
  });

  it("limits per IP across emails", async () => {
    const ip = "203.0.113.7";
    for (let i = 0; i < 30; i++) {
      await expect(login({ email: uniqueEmail("ipx"), password: "nope nope nope" }, { ip })).rejects.toBeInstanceOf(
        UnauthenticatedError,
      );
    }
    await expect(login({ email: uniqueEmail("ipx"), password: "nope nope nope" }, { ip })).rejects.toBeInstanceOf(
      RateLimitedError,
    );
    // other IPs unaffected
    await expect(login({ email: uniqueEmail("ipx"), password: "nope nope nope" }, { ip: "203.0.113.8" })).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });

  it("reset-password sets a new password, revokes sessions, clears lockout", async () => {
    const { email, token } = await makeUser();
    for (let i = 0; i < 5; i++) await login({ email, password: "nope nope nope" }).catch(() => {});
    await adminResetPassword(email, "a brand new long password");
    expect(await resolveSession(token)).toBeNull();
    await expect(login({ email, password: PASSWORD })).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(await login({ email, password: "a brand new long password" })).toBeTruthy();
  });
});

describe("registration default", () => {
  it("is closed once a user exists unless ALLOW_REGISTRATION=true", async () => {
    await makeUser();
    delete process.env.ALLOW_REGISTRATION;
    try {
      await expect(register({ name: "x", email: uniqueEmail(), password: PASSWORD })).rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      process.env.ALLOW_REGISTRATION = "true";
    }
  });
});
