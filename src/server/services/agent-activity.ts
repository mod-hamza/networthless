import { and, desc, eq, getTableColumns, getTableName, gt, ilike, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { PgTable, type AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { AGENT_RUN_STATUSES, AGENT_SOURCES, agentRun, agentToolCall, pendingApproval } from "@/db/schema/agent";
import { changeRecord, changeSet } from "@/db/schema/audit";
import { household } from "@/db/schema/identity";
import { ForbiddenError, NotFoundError } from "../errors";
import { defineService, type Helpers } from "../service";
import type { Context } from "../context";
import type { Tx } from "@/db";

/** Entities a rollback may touch. Secrets, tokens, settings and money-moving FX are excluded. */
const NO_ROLLBACK = new Set(["api_token", "agent_settings", "provider", "household", "fx_rate", "attachment"]);

const TABLES: Map<string, PgTable> = (() => {
  const m = new Map<string, PgTable>();
  for (const v of Object.values(schema)) {
    if (v instanceof PgTable) m.set(getTableName(v), v);
  }
  return m;
})();

function requireUser(ctx: Context) {
  if (ctx.actor !== "user") throw new ForbiddenError("Only a person can do this");
}

/* ---------------------------------------------------------------- */
/* reading                                                           */
/* ---------------------------------------------------------------- */

export const listRuns = defineService({
  name: "agentActivity.listRuns",
  action: "agent_run.read",
  write: false,
  input: z.object({
    status: z.enum(AGENT_RUN_STATUSES).optional(),
    source: z.enum(AGENT_SOURCES).optional(),
    q: z.string().trim().max(200).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async handler(ctx, input, tx) {
    requireUser(ctx);
    const where: SQL[] = [eq(agentRun.householdId, ctx.householdId)];
    if (input.status) where.push(eq(agentRun.status, input.status));
    if (input.source) where.push(eq(agentRun.source, input.source));
    if (input.q) where.push(ilike(agentRun.prompt, `%${input.q.replace(/[%_\\]/g, "\\$&")}%`));
    if (input.from) where.push(gt(agentRun.createdAt, input.from));
    if (input.to) where.push(lt(agentRun.createdAt, input.to));
    return tx
      .select()
      .from(agentRun)
      .where(and(...where))
      .orderBy(desc(agentRun.createdAt), desc(agentRun.id))
      .limit(input.limit)
      .offset(input.offset);
  },
});

export const getRun = defineService({
  name: "agentActivity.getRun",
  action: "agent_run.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    requireUser(ctx);
    const [run] = await tx.select().from(agentRun).where(and(eq(agentRun.id, input.id), eq(agentRun.householdId, ctx.householdId)));
    if (!run) throw new NotFoundError("Run not found");
    const toolCalls = await tx
      .select()
      .from(agentToolCall)
      .where(and(eq(agentToolCall.runId, run.id), eq(agentToolCall.householdId, ctx.householdId)))
      .orderBy(agentToolCall.sequence);
    const approvals = await tx
      .select()
      .from(pendingApproval)
      .where(and(eq(pendingApproval.runId, run.id), eq(pendingApproval.householdId, ctx.householdId)))
      .orderBy(pendingApproval.createdAt);
    const ids = new Set<string>();
    if (run.changeSetId) ids.add(run.changeSetId);
    for (const t of toolCalls) {
      const out = t.output as { changeSetIds?: string[] } | null;
      for (const id of out?.changeSetIds ?? []) ids.add(id);
    }
    const changeSets = ids.size
      ? await tx
          .select()
          .from(changeSet)
          .where(and(inArray(changeSet.id, [...ids]), eq(changeSet.householdId, ctx.householdId)))
          .orderBy(changeSet.createdAt)
      : [];
    const records = changeSets.length
      ? await tx
          .select()
          .from(changeRecord)
          .where(and(inArray(changeRecord.changeSetId, changeSets.map((c) => c.id)), eq(changeRecord.householdId, ctx.householdId)))
          .orderBy(changeRecord.id)
      : [];
    return {
      run,
      toolCalls,
      approvals,
      changeSets: changeSets.map((c) => ({ ...c, records: records.filter((r) => r.changeSetId === c.id) })),
    };
  },
});

/* ---------------------------------------------------------------- */
/* rollback                                                          */
/* ---------------------------------------------------------------- */

export type Conflict = { recordId: string; entity: string; entityId: string; changedAt: Date; changedBy: string; reason: "changed_after" };
export type RollbackResult = { applied: boolean; conflicts: Conflict[]; restored: number; skipped: number; changeSetId: string | null };
type RecordRow = typeof changeRecord.$inferSelect;

/** Rebuild a drizzle-typed row patch from a JSON snapshot (bigint and timestamps arrive as strings). */
function coerce(table: PgTable, snap: Record<string, unknown>): Record<string, unknown> {
  const cols = getTableColumns(table) as Record<string, AnyPgColumn>;
  const out: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(cols)) {
    if (!(k in snap)) continue;
    const v = snap[k];
    if (v === null || v === undefined) out[k] = null;
    else if (col.dataType === "bigint" && (typeof v === "string" || typeof v === "number")) out[k] = BigInt(v);
    else if (col.dataType === "date" && typeof v === "string") out[k] = new Date(v);
    else out[k] = v;
  }
  return out;
}

async function currentRow(tx: Tx, table: PgTable, householdId: string, id: string): Promise<Record<string, unknown> | null> {
  const cols = getTableColumns(table) as Record<string, AnyPgColumn>;
  if (!cols.householdId || !cols.id) return null;
  const rows = await tx.select().from(table).where(and(eq(cols.id, id), eq(cols.householdId, householdId)));
  return (rows[0] as Record<string, unknown> | undefined) ?? null;
}

async function findConflicts(tx: Tx, ctx: Context, records: RecordRow[]): Promise<Conflict[]> {
  const out: Conflict[] = [];
  for (const r of records) {
    const [later] = await tx
      .select({ id: changeRecord.id, createdAt: changeRecord.createdAt, actor: changeRecord.actor })
      .from(changeRecord)
      .where(
        and(
          eq(changeRecord.householdId, ctx.householdId),
          eq(changeRecord.entity, r.entity),
          eq(changeRecord.entityId, r.entityId),
          ne(changeRecord.changeSetId, r.changeSetId),
          gt(changeRecord.id, r.id),
        ),
      )
      .orderBy(desc(changeRecord.id))
      .limit(1);
    if (later) out.push({ recordId: r.id, entity: r.entity, entityId: r.entityId, changedAt: later.createdAt, changedBy: later.actor, reason: "changed_after" });
  }
  return out;
}

async function applyRecord(tx: Tx, ctx: Context, r: RecordRow, record: Helpers["record"]): Promise<boolean> {
  const table = TABLES.get(r.entity);
  if (!table || NO_ROLLBACK.has(r.entity)) return false;
  const cols = getTableColumns(table) as Record<string, AnyPgColumn>;
  if (!cols.householdId || !cols.id) return false;
  const now = new Date();
  const cur = await currentRow(tx, table, ctx.householdId, r.entityId);
  const where = and(eq(cols.id, r.entityId), eq(cols.householdId, ctx.householdId));
  const before = (r.before ?? null) as Record<string, unknown> | null;

  if (r.op === "create") {
    if (!cur) return true;
    if (cols.deletedAt) {
      if (cur.deletedAt) return true;
      const [after] = await tx.update(table).set({ deletedAt: now } as never).where(where).returning();
      await record(r.entity, r.entityId, "delete", cur, after);
    } else {
      await tx.delete(table).where(where);
      await record(r.entity, r.entityId, "delete", cur, null);
    }
    return true;
  }
  if (!before) return false;
  const patch = coerce(table, before);
  delete patch.id;
  delete patch.householdId;
  delete patch.createdAt;
  if (cols.updatedAt) patch.updatedAt = now;
  if (!cur) {
    // Row was hard deleted: re-insert the snapshot.
    const [after] = await tx.insert(table).values({ ...coerce(table, before), id: r.entityId, householdId: ctx.householdId } as never).returning();
    await record(r.entity, r.entityId, "restore", null, after);
    return true;
  }
  const [after] = await tx.update(table).set(patch as never).where(where).returning();
  await record(r.entity, r.entityId, r.op === "delete" ? "restore" : "update", cur, after);
  return true;
}

async function rollbackRecords(ctx: Context, tx: Tx, helpers: Helpers, records: RecordRow[], opts: { force?: boolean; skip?: string[] }): Promise<RollbackResult> {
  const skip = new Set(opts.skip ?? []);
  const ordered = [...records].filter((r) => !skip.has(r.id)).sort((a, b) => (a.id < b.id ? 1 : -1));
  const conflicts = await findConflicts(tx, ctx, ordered);
  if (conflicts.length > 0 && !opts.force) {
    return { applied: false, conflicts, restored: 0, skipped: skip.size, changeSetId: null };
  }
  let restored = 0;
  let skipped = skip.size;
  for (const r of ordered) {
    if (await applyRecord(tx, ctx, r, helpers.record)) restored += 1;
    else skipped += 1;
  }
  return { applied: true, conflicts, restored, skipped, changeSetId: null };
}

/** Undo every record of a change set, newest first. Conflicts are returned instead of applied unless `force`. */
export const rollbackChangeSet = defineService({
  name: "agentActivity.rollbackChangeSet",
  action: "agent_run.rollback",
  write: true,
  input: z.object({ id: z.uuid(), force: z.boolean().optional(), skip: z.array(z.uuid()).max(500).optional() }),
  async handler(ctx, input, tx, helpers) {
    requireUser(ctx);
    const [cs] = await tx.select().from(changeSet).where(and(eq(changeSet.id, input.id), eq(changeSet.householdId, ctx.householdId)));
    if (!cs) throw new NotFoundError("Change set not found");
    const records = await tx
      .select()
      .from(changeRecord)
      .where(and(eq(changeRecord.changeSetId, cs.id), eq(changeRecord.householdId, ctx.householdId)));
    return rollbackRecords(ctx, tx, helpers, records, { force: input.force, skip: input.skip });
  },
});

/** Undo a single change record. */
export const rollbackRecord = defineService({
  name: "agentActivity.rollbackRecord",
  action: "agent_run.rollback",
  write: true,
  input: z.object({ id: z.uuid(), force: z.boolean().optional() }),
  async handler(ctx, input, tx, helpers) {
    requireUser(ctx);
    const [rec] = await tx.select().from(changeRecord).where(and(eq(changeRecord.id, input.id), eq(changeRecord.householdId, ctx.householdId)));
    if (!rec) throw new NotFoundError("Change record not found");
    return rollbackRecords(ctx, tx, helpers, [rec], { force: input.force });
  },
});

/* ---------------------------------------------------------------- */
/* retention                                                         */
/* ---------------------------------------------------------------- */

/**
 * Delete agent runs (with tool calls and approvals) older than each household's agent_log_retention_days.
 * Change sets and records stay: they are the audit trail of the data itself. For the job scheduler.
 */
export async function purgeAgentLogs(now: Date = new Date()): Promise<{ runs: number; toolCalls: number; approvals: number }> {
  const households = await db
    .select({ id: household.id, days: household.agentLogRetentionDays })
    .from(household)
    .where(isNull(household.deletedAt));
  const totals = { runs: 0, toolCalls: 0, approvals: 0 };
  for (const h of households) {
    const cutoff = new Date(now.getTime() - h.days * 86_400_000);
    const old = sql`select ${agentRun.id} from ${agentRun} where ${agentRun.householdId} = ${h.id} and ${agentRun.createdAt} < ${cutoff.toISOString()}::timestamptz and ${agentRun.status} <> 'running'`;
    const a = await db.delete(pendingApproval).where(and(eq(pendingApproval.householdId, h.id), sql`${pendingApproval.runId} in (${old})`)).returning({ id: pendingApproval.id });
    const t = await db.delete(agentToolCall).where(and(eq(agentToolCall.householdId, h.id), sql`${agentToolCall.runId} in (${old})`)).returning({ id: agentToolCall.id });
    const r = await db
      .delete(agentRun)
      .where(and(eq(agentRun.householdId, h.id), lt(agentRun.createdAt, cutoff), ne(agentRun.status, "running")))
      .returning({ id: agentRun.id });
    totals.approvals += a.length;
    totals.toolCalls += t.length;
    totals.runs += r.length;
  }
  return totals;
}
