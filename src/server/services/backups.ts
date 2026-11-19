import { and, desc, eq, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { backupRun } from "@/db/schema/ops";
import type { Context } from "../context";
import { defineService } from "../service";

/**
 * backup_run is instance-wide: the backup sidecar has no household, so its rows carry household_id NULL.
 * Rows that name this household are included too.
 */
const visibleRuns = (ctx: Context): SQL | undefined =>
  or(isNull(backupRun.householdId), eq(backupRun.householdId, ctx.householdId));

export const listBackupRuns = defineService({
  name: "backup.list",
  action: "backup.read",
  input: z.object({ limit: z.number().int().min(1).max(200).default(30) }),
  write: false,
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(backupRun)
      .where(visibleRuns(ctx))
      .orderBy(desc(backupRun.startedAt))
      .limit(input.limit);
  },
});

/** status: "none" when no run exists, else the status of the newest run. */
export const lastBackupStatus = defineService({
  name: "backup.status",
  action: "backup.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const [lastRun] = await tx
      .select()
      .from(backupRun)
      .where(visibleRuns(ctx))
      .orderBy(desc(backupRun.startedAt))
      .limit(1);
    const [lastSucceeded] = await tx
      .select()
      .from(backupRun)
      .where(and(visibleRuns(ctx), eq(backupRun.status, "succeeded")))
      .orderBy(desc(backupRun.finishedAt))
      .limit(1);
    return {
      status: lastRun ? lastRun.status : ("none" as const),
      lastRun: lastRun ?? null,
      lastSucceeded: lastSucceeded ?? null,
    };
  },
});
