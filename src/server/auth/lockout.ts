import { and, count, eq, gt, max, sql } from "drizzle-orm";
import { db } from "@/db";
import { loginAttempt } from "@/db/schema/identity";
import { RateLimitedError } from "../errors";

export const EMAIL_FREE_FAILURES = 5; // failures before lockout starts
export const EMAIL_BASE_DELAY_S = 30; // doubles per extra failure
export const EMAIL_MAX_DELAY_S = 3600;
export const IP_WINDOW_S = 15 * 60;
export const IP_MAX_FAILURES = 30;
const EMAIL_WINDOW_S = 24 * 3600;

/** Seconds of lockout after n consecutive failures (n >= EMAIL_FREE_FAILURES). */
export function lockoutDelaySeconds(n: number): number {
  if (n < EMAIL_FREE_FAILURES) return 0;
  return Math.min(EMAIL_BASE_DELAY_S * 2 ** (n - EMAIL_FREE_FAILURES), EMAIL_MAX_DELAY_S);
}

/** Throws RateLimitedError when this email or IP is currently locked. Does not record anything. */
export async function assertLoginAllowed(email: string, ip: string | null, now = new Date()): Promise<void> {
  const dayAgo = new Date(now.getTime() - EMAIL_WINDOW_S * 1000);

  const [ls] = await db
    .select({ at: max(loginAttempt.createdAt) })
    .from(loginAttempt)
    .where(and(eq(loginAttempt.email, email), eq(loginAttempt.success, true)));
  const since = ls?.at && ls.at > dayAgo ? ls.at : dayAgo;

  const [f] = await db
    .select({ n: count(), last: max(loginAttempt.createdAt) })
    .from(loginAttempt)
    .where(and(eq(loginAttempt.email, email), eq(loginAttempt.success, false), gt(loginAttempt.createdAt, since)));
  if (f && f.last && f.n >= EMAIL_FREE_FAILURES) {
    const until = f.last.getTime() + lockoutDelaySeconds(f.n) * 1000;
    if (until > now.getTime()) {
      throw new RateLimitedError("Too many failed attempts. Try again later.", Math.ceil((until - now.getTime()) / 1000));
    }
  }

  if (ip) {
    const windowStart = new Date(now.getTime() - IP_WINDOW_S * 1000);
    const [i] = await db
      .select({ n: count(), first: sql<Date>`min(${loginAttempt.createdAt})` })
      .from(loginAttempt)
      .where(and(eq(loginAttempt.ip, ip), eq(loginAttempt.success, false), gt(loginAttempt.createdAt, windowStart)));
    if (i && i.n >= IP_MAX_FAILURES) {
      const first = new Date(i.first).getTime();
      throw new RateLimitedError(
        "Too many failed attempts from this address. Try again later.",
        Math.max(1, Math.ceil((first + IP_WINDOW_S * 1000 - now.getTime()) / 1000)),
      );
    }
  }
}

export async function recordLoginAttempt(email: string | null, ip: string | null, success: boolean) {
  await db.insert(loginAttempt).values({ email, ip, success });
}

/** Clear failures for an email. Used by `pnpm cli unlock` and password reset. */
export async function clearFailures(email: string) {
  await db.delete(loginAttempt).where(and(eq(loginAttempt.email, email), eq(loginAttempt.success, false)));
}
