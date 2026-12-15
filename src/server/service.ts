import { sql } from "drizzle-orm";
import type { z } from "zod";
import { db as defaultDb, type Db, type Tx } from "@/db";
import { changeRecord, changeSet } from "@/db/schema/audit";
import type { Op } from "@/db/schema/audit";
import { WRITE_ROLES, type Context } from "./context";
import { ForbiddenError, ValidationError } from "./errors";
import { isDestructiveAction } from "./agent/matrix";
import { getRunState } from "./agent/run-state";
import { consumeApproval, loadPolicy, type AgentPolicy } from "./agent/store";
import { ApprovalRequiredError, checkPermission, type AgentExt } from "./permissions";

export type Helpers = {
  /** Write a change_record (and lazily the parent change_set). Call once per entity mutated. */
  record(entity: string, entityId: string, op: Op, before: unknown, after: unknown): Promise<void>;
};

export type ServiceDef<S extends z.ZodType, R> = {
  /** e.g. "household.update" */
  name: string;
  /** permission action type, e.g. "transaction.create" */
  action: string;
  input: S;
  /** true = requires a writing role (viewer denied) */
  write: boolean;
  handler: (ctx: Context, input: z.output<S>, tx: Tx, helpers: Helpers) => Promise<R>;
};

/** jsonb cannot hold bigint or Buffer; snapshot as strings and drop encrypted blobs. */
function toJsonSafe(value: unknown): unknown {
  if (value == null) return null;
  return JSON.parse(
    JSON.stringify(value, (_k, v) => {
      if (typeof v === "bigint") return v.toString();
      if (v && typeof v === "object" && v.type === "Buffer") return "[binary]";
      return v;
    }),
  );
}

/** Swappable for tests that want a different db. Services use the shared client by default. */
let activeDb: Db | null = null;
export function setServiceDb(d: Db | null) {
  activeDb = d;
}

export function defineService<S extends z.ZodType, R>(def: ServiceDef<S, R>) {
  const run = async (ctx: Context, rawInput: z.input<S>): Promise<R> => {
    const parsed = def.input.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid input", parsed.error.issues);
    }
    if (def.write && !WRITE_ROLES.includes(ctx.role)) {
      throw new ForbiddenError("Your role cannot make changes");
    }
    const perm = await checkPermission(ctx, def.action);
    const ext = ctx as Context & AgentExt;
    const isAgent = ctx.actor === "agent";
    const approved = perm?.approved === true;
    const runState = isAgent && ext.runId ? getRunState(ext.runId) : undefined;
    let policy: AgentPolicy | null = null;
    const getPolicy = async () => (policy ??= await loadPolicy(ctx.householdId));

    // Untrusted-read guard: destructive calls after reading user-controlled text need a human.
    if (isAgent && !approved && runState?.untrustedRead && isDestructiveAction(def.action)) {
      if ((await getPolicy()).untrustedConfirm) throw new ApprovalRequiredError(def.action, "untrusted");
    }
    let counted = 0;
    const bulkLimit = isAgent && !approved && runState ? (await getPolicy()).bulkLimit : null;

    const d = activeDb ?? defaultDb;
    try {
      return await d.transaction(async (tx) => {
      // Scope for any RLS policy / audit trigger added later. Transaction-local.
      await tx.execute(sql`select set_config('app.household_id', ${ctx.householdId}, true)`);

      let changeSetId: string | null = null;
      const helpers: Helpers = {
        async record(entity, entityId, op, before, after) {
          if (!changeSetId) {
            const [cs] = await tx
              .insert(changeSet)
              .values({ householdId: ctx.householdId, actor: ctx.actor, userId: ctx.userId, label: def.name })
              .returning({ id: changeSet.id });
            changeSetId = cs.id;
            if (isAgent) ext.onChangeSet?.(cs.id);
          }
          if (bulkLimit !== null && runState) {
            if (op === "delete" && runState.untrustedRead && (await getPolicy()).untrustedConfirm) {
              throw new ApprovalRequiredError(def.action, "untrusted");
            }
            if (runState.changed + 1 > bulkLimit) {
              throw new ApprovalRequiredError(def.action, "bulk", { count: runState.changed + 1, limit: bulkLimit });
            }
            runState.changed += 1;
            counted += 1;
          }
          await tx.insert(changeRecord).values({
            householdId: ctx.householdId,
            changeSetId,
            entity,
            entityId,
            op,
            before: toJsonSafe(before),
            after: toJsonSafe(after),
            actor: ctx.actor,
          });
        },
      };
      const out = await def.handler(ctx, parsed.data, tx, helpers);
      if (isAgent && approved && ext.approvalId) await consumeApproval(tx, ctx.householdId, ext.approvalId);
      return out;
      });
    } catch (e) {
      if (runState && counted > 0) runState.changed -= counted;
      throw e;
    }
  };
  return Object.assign(run, { serviceName: def.name, action: def.action, write: def.write, inputSchema: def.input as S });
}
