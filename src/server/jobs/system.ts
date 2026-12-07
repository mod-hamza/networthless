import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { household, householdMember } from "@/db/schema/identity";
import { jobLog } from "@/db/schema/ops";
import type { Context } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { jsonSafe } from "./events";

/**
 * Context for background work: actor "system", role owner. Context.userId is a required string, so
 * it is the household owner's id (oldest owner membership); audit rows still carry actor "system".
 */
export async function systemCtx(householdId: string): Promise<Context> {
  const [owner] = await db
    .select({ userId: householdMember.userId })
    .from(householdMember)
    .where(and(eq(householdMember.householdId, householdId), eq(householdMember.role, "owner")))
    .orderBy(asc(householdMember.createdAt))
    .limit(1);
  if (!owner) throw new NotFoundError("Household has no owner");
  return { userId: owner.userId, householdId, role: "owner", actor: "system" };
}

export type HouseholdRunResult = { householdId: string; ok: boolean; error?: string };

/** Run `fn` once per live household, logging each run to job_log. One failure never stops the rest. */
export async function runForHouseholds(
  name: string,
  fn: (ctx: Context) => Promise<unknown>,
): Promise<HouseholdRunResult[]> {
  const households = await db.select({ id: household.id }).from(household).where(isNull(household.deletedAt));
  const results: HouseholdRunResult[] = [];
  for (const h of households) {
    const [log] = await db
      .insert(jobLog)
      .values({ householdId: h.id, name, status: "running" })
      .returning({ id: jobLog.id });
    try {
      const out = await fn(await systemCtx(h.id));
      await db
        .update(jobLog)
        .set({ status: "succeeded", meta: jsonSafe(out) as Record<string, unknown>, finishedAt: new Date() })
        .where(eq(jobLog.id, log.id));
      results.push({ householdId: h.id, ok: true });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await db.update(jobLog).set({ status: "failed", error, finishedAt: new Date() }).where(eq(jobLog.id, log.id));
      results.push({ householdId: h.id, ok: false, error });
    }
  }
  return results;
}
