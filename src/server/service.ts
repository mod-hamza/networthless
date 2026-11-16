import { sql } from "drizzle-orm";
import type { z } from "zod";
import { db as defaultDb, type Db, type Tx } from "@/db";
import { changeRecord, changeSet } from "@/db/schema/audit";
import type { Op } from "@/db/schema/audit";
import { WRITE_ROLES, type Context } from "./context";
import { ForbiddenError, ValidationError } from "./errors";
import { checkPermission } from "./permissions";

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
    checkPermission(ctx, def.action);

    const d = activeDb ?? defaultDb;
    return d.transaction(async (tx) => {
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
      return def.handler(ctx, parsed.data, tx, helpers);
    });
  };
  return Object.assign(run, { serviceName: def.name, action: def.action });
}
