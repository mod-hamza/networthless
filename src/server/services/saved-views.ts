import { and, asc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { savedView } from "@/db/schema/reporting";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { transactionFilterSchema } from "./transactions";

const sortSchema = z.object({ sortBy: z.enum(["date", "amount"]), sortDir: z.enum(["asc", "desc"]) });

/** Transactions views use the list filter schema; other scopes keep a free-form object. */
function parseFilter(scope: string, filter: unknown): Record<string, unknown> {
  if (scope === "transactions") {
    const r = transactionFilterSchema.safeParse(filter ?? {});
    if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "Invalid filter", r.error.issues);
    return r.data as Record<string, unknown>;
  }
  const r = z.record(z.string(), z.unknown()).safeParse(filter ?? {});
  if (!r.success) throw new ValidationError("Invalid filter");
  return r.data;
}

/** Own views plus household-shared views (user_id null). */
const visible = (ctx: { householdId: string; userId: string }) =>
  and(
    eq(savedView.householdId, ctx.householdId),
    isNull(savedView.deletedAt),
    or(isNull(savedView.userId), eq(savedView.userId, ctx.userId)),
  );

export const createSavedView = defineService({
  name: "savedView.create",
  action: "savedView.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1).max(80),
    scope: z.string().trim().min(1).max(40).default("transactions"),
    filter: z.unknown().optional(),
    sort: sortSchema.optional(),
    /** true = visible to the whole household. */
    shared: z.boolean().default(false),
  }),
  async handler(ctx, input, tx, { record }) {
    const filter = parseFilter(input.scope, input.filter);
    const [row] = await tx
      .insert(savedView)
      .values({
        householdId: ctx.householdId,
        userId: input.shared ? null : ctx.userId,
        name: input.name,
        scope: input.scope,
        filter,
        sort: input.sort ?? null,
      })
      .returning();
    await record("saved_view", row.id, "create", null, row);
    return row;
  },
});

export const listSavedViews = defineService({
  name: "savedView.list",
  action: "savedView.read",
  write: false,
  input: z.object({ scope: z.string().trim().min(1).max(40).optional() }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(savedView)
      .where(and(visible(ctx), input.scope ? eq(savedView.scope, input.scope) : undefined))
      .orderBy(asc(savedView.name), asc(savedView.id));
  },
});

export const getSavedView = defineService({
  name: "savedView.get",
  action: "savedView.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const [row] = await tx.select().from(savedView).where(and(visible(ctx), eq(savedView.id, input.id)));
    if (!row) throw new NotFoundError("Saved view not found");
    return row;
  },
});

export const updateSavedView = defineService({
  name: "savedView.update",
  action: "savedView.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(80).optional(),
    filter: z.unknown().optional(),
    sort: sortSchema.nullable().optional(),
    shared: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx.select().from(savedView).where(and(visible(ctx), eq(savedView.id, input.id)));
    if (!before) throw new NotFoundError("Saved view not found");
    const set: Partial<typeof savedView.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) set.name = input.name;
    if (input.filter !== undefined) set.filter = parseFilter(before.scope, input.filter);
    if (input.sort !== undefined) set.sort = input.sort;
    if (input.shared !== undefined) set.userId = input.shared ? null : ctx.userId;
    const [after] = await tx
      .update(savedView)
      .set(set)
      .where(and(eq(savedView.id, input.id), eq(savedView.householdId, ctx.householdId)))
      .returning();
    await record("saved_view", input.id, "update", before, after);
    return after;
  },
});

export const deleteSavedView = defineService({
  name: "savedView.delete",
  action: "savedView.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx.select().from(savedView).where(and(visible(ctx), eq(savedView.id, input.id)));
    if (!before) throw new NotFoundError("Saved view not found");
    const now = new Date();
    const [after] = await tx
      .update(savedView)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(savedView.id, input.id), eq(savedView.householdId, ctx.householdId)))
      .returning();
    await record("saved_view", input.id, "delete", before, after);
    return { id: input.id };
  },
});
