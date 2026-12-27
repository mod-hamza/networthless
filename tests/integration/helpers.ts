// Must be imported before any "@/db" consumer so the shared client targets the test DB.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://networthless:networthless@localhost:5433/networthless_test";
// Tests create many users; the closed-by-default case is covered in auth.test.ts.
process.env.ALLOW_REGISTRATION = "true";

import { db } from "@/db";
import { loginAttempt } from "@/db/schema/identity";
import type { Context } from "@/server/context";
import { register, resolveSession } from "@/server/services/auth";

let n = 0;
export const PASSWORD = "correct horse battery staple";

export function uniqueEmail(prefix = "user") {
  n += 1;
  return `${prefix}-${Date.now()}-${n}@example.test`;
}

/** Registers a user+household and returns its Context (owner). */
export async function makeUser(opts: { email?: string; baseCurrency?: string; timezone?: string } = {}) {
  const email = opts.email ?? uniqueEmail();
  const s = await register({
    name: "Test User",
    email,
    password: PASSWORD,
    baseCurrency: opts.baseCurrency ?? "USD",
    timezone: opts.timezone ?? "UTC",
  });
  const ctx = (await resolveSession(s.token)) as Context & { sessionId: string };
  return { email, ctx, token: s.token };
}

export async function clearAttempts() {
  await db.delete(loginAttempt);
}

export { db };
