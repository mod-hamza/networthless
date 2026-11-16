import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { category, payee, payeeAlias } from "@/db/schema/categorization";
import { transaction } from "@/db/schema/transactions";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";

/** Audit snapshots are jsonb; bigint money columns must be stringified first. */
const snap = (v: unknown) =>
  v == null ? null : JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)));
const audit =
  (rec: Helpers["record"]): Helpers["record"] =>
  (entity, entityId, op, before, after) =>
    rec(entity, entityId, op, snap(before), snap(after));

type PayeeRow = typeof payee.$inferSelect;
type AliasRow = typeof payeeAlias.$inferSelect;

/** Anything that can run select(): a transaction or the shared client. */
type Queryable = Pick<Tx, "select">;

/** Household-scoped, live payee lookup. Cross-household ids look missing. */
async function loadPayee(tx: Tx, ctx: Context, id: string): Promise<PayeeRow> {
  const [row] = await tx
    .select()
    .from(payee)
    .where(and(eq(payee.id, id), eq(payee.householdId, ctx.householdId), isNull(payee.deletedAt)));
  if (!row) throw new NotFoundError("Payee not found");
  return row;
}

async function assertDefaultCategory(tx: Tx, householdId: string, categoryId: string) {
  const [row] = await tx
    .select({ id: category.id })
    .from(category)
    .where(and(eq(category.id, categoryId), eq(category.householdId, householdId), isNull(category.deletedAt)));
  if (!row) throw new ValidationError("Default category not found");
}

async function assertUniqueName(tx: Tx, householdId: string, name: string, excludeId?: string) {
  const [dup] = await tx
    .select({ id: payee.id })
    .from(payee)
    .where(
      and(
        eq(payee.householdId, householdId),
        isNull(payee.deletedAt),
        sql`lower(${payee.name}) = lower(${name})`,
        excludeId ? ne(payee.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (dup) throw new ConflictError(`Payee "${name}" already exists`);
}

const payeeName = z.string().trim().min(1).max(120);
const aliasText = z.string().trim().min(1).max(120);

export const createPayee = defineService({
  name: "payee.create",
  action: "payee.create",
  write: true,
  input: z.object({ name: payeeName, defaultCategoryId: z.uuid().nullish() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    await assertUniqueName(tx, ctx.householdId, input.name);
    if (input.defaultCategoryId) await assertDefaultCategory(tx, ctx.householdId, input.defaultCategoryId);
    const [row] = await tx
      .insert(payee)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        defaultCategoryId: input.defaultCategoryId ?? null,
      })
      .returning();
    await record("payee", row.id, "create", null, row);
    return row;
  },
});

export const updatePayee = defineService({
  name: "payee.update",
  action: "payee.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: payeeName.optional(),
    defaultCategoryId: z.uuid().nullable().optional(),
  }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const before = await loadPayee(tx, ctx, input.id);
    if (input.name !== undefined && input.name.toLowerCase() !== before.name.toLowerCase()) {
      await assertUniqueName(tx, ctx.householdId, input.name, before.id);
    }
    if (input.defaultCategoryId) await assertDefaultCategory(tx, ctx.householdId, input.defaultCategoryId);

    const patch = Object.fromEntries(Object.entries(input).filter(([k, v]) => k !== "id" && v !== undefined));
    if (Object.keys(patch).length === 0) return before;

    const [after] = await tx
      .update(payee)
      .set(patch)
      .where(and(eq(payee.id, before.id), eq(payee.householdId, ctx.householdId)))
      .returning();
    await record("payee", before.id, "update", before, after);
    return after;
  },
});

export const addPayeeAlias = defineService({
  name: "payee.addAlias",
  action: "payee.update",
  write: true,
  input: z.object({ payeeId: z.uuid(), alias: aliasText }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const owner = await loadPayee(tx, ctx, input.payeeId);
    const [existing] = await tx
      .select()
      .from(payeeAlias)
      .where(
        and(
          eq(payeeAlias.householdId, ctx.householdId),
          sql`lower(${payeeAlias.alias}) = lower(${input.alias})`,
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.payeeId === owner.id) return existing;
      throw new ConflictError(`Alias "${input.alias}" already belongs to another payee`);
    }
    const [row] = await tx
      .insert(payeeAlias)
      .values({ householdId: ctx.householdId, payeeId: owner.id, alias: input.alias })
      .returning();
    await record("payee_alias", row.id, "create", null, row);
    return row;
  },
});

export const removePayeeAlias = defineService({
  name: "payee.removeAlias",
  action: "payee.update",
  write: true,
  input: z.object({ aliasId: z.uuid() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const [before] = await tx
      .select()
      .from(payeeAlias)
      .where(and(eq(payeeAlias.id, input.aliasId), eq(payeeAlias.householdId, ctx.householdId)));
    if (!before) throw new NotFoundError("Alias not found");
    // payee_alias has no soft-delete column; the row is a lookup entry, so it is removed.
    await tx
      .delete(payeeAlias)
      .where(and(eq(payeeAlias.id, before.id), eq(payeeAlias.householdId, ctx.householdId)));
    await record("payee_alias", before.id, "delete", before, null);
    return { removed: true };
  },
});

export const mergePayees = defineService({
  name: "payee.merge",
  action: "payee.merge",
  write: true,
  input: z
    .object({ sourceId: z.uuid(), targetId: z.uuid() })
    .refine((d) => d.sourceId !== d.targetId, "Cannot merge a payee into itself"),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const hh = ctx.householdId;
    const source = await loadPayee(tx, ctx, input.sourceId);
    const target = await loadPayee(tx, ctx, input.targetId);

    // 1. Transactions point at the target.
    const txs = await tx
      .select()
      .from(transaction)
      .where(and(eq(transaction.payeeId, source.id), eq(transaction.householdId, hh)));
    for (const t of txs) {
      const [after] = await tx
        .update(transaction)
        .set({ payeeId: target.id })
        .where(and(eq(transaction.id, t.id), eq(transaction.householdId, hh)))
        .returning();
      await record("transaction", t.id, "update", t, after);
    }

    // 2. Aliases move with the payee.
    const aliases = await tx
      .select()
      .from(payeeAlias)
      .where(and(eq(payeeAlias.payeeId, source.id), eq(payeeAlias.householdId, hh)));
    for (const a of aliases) {
      const [after] = await tx
        .update(payeeAlias)
        .set({ payeeId: target.id })
        .where(and(eq(payeeAlias.id, a.id), eq(payeeAlias.householdId, hh)))
        .returning();
      await record("payee_alias", a.id, "update", a, after);
    }

    // 3. The source's old name becomes an alias, so future bank strings still resolve.
    if (source.name.toLowerCase() !== target.name.toLowerCase()) {
      const [clash] = await tx
        .select({ id: payeeAlias.id })
        .from(payeeAlias)
        .where(
          and(
            eq(payeeAlias.householdId, hh),
            sql`lower(${payeeAlias.alias}) = lower(${source.name})`,
          ),
        )
        .limit(1);
      if (!clash) {
        const [row] = await tx
          .insert(payeeAlias)
          .values({ householdId: hh, payeeId: target.id, alias: source.name })
          .returning();
        await record("payee_alias", row.id, "create", null, row);
      }
    }

    // 4. Keep a default category if the target has none.
    if (!target.defaultCategoryId && source.defaultCategoryId) {
      const [after] = await tx
        .update(payee)
        .set({ defaultCategoryId: source.defaultCategoryId })
        .where(and(eq(payee.id, target.id), eq(payee.householdId, hh)))
        .returning();
      await record("payee", target.id, "update", target, after);
    }

    // 5. Soft-delete the source.
    const [gone] = await tx
      .update(payee)
      .set({ deletedAt: new Date() })
      .where(and(eq(payee.id, source.id), eq(payee.householdId, hh)))
      .returning();
    await record("payee", source.id, "delete", source, gone);

    return {
      sourceId: source.id,
      targetId: target.id,
      transactionsMoved: txs.length,
      aliasesMoved: aliases.length,
    };
  },
});

export const listPayees = defineService({
  name: "payee.list",
  action: "payee.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const hh = ctx.householdId;
    const rows = await tx
      .select()
      .from(payee)
      .where(and(eq(payee.householdId, hh), isNull(payee.deletedAt)))
      .orderBy(asc(payee.name));

    const aliases = await tx
      .select()
      .from(payeeAlias)
      .where(eq(payeeAlias.householdId, hh))
      .orderBy(asc(payeeAlias.alias));
    const aliasesByPayee = new Map<string, AliasRow[]>();
    for (const a of aliases) {
      const list = aliasesByPayee.get(a.payeeId) ?? [];
      list.push(a);
      aliasesByPayee.set(a.payeeId, list);
    }

    // usageCount = transactions on live rows that reference this payee.
    const usage = await tx
      .select({ payeeId: transaction.payeeId, count: sql<number>`count(*)::int` })
      .from(transaction)
      .where(and(eq(transaction.householdId, hh), isNull(transaction.deletedAt)))
      .groupBy(transaction.payeeId);
    const usageById = new Map(usage.map((u) => [u.payeeId, u.count]));

    return rows.map((r) => ({
      ...r,
      aliases: aliasesByPayee.get(r.id) ?? [],
      usageCount: usageById.get(r.id) ?? 0,
    }));
  },
});

/**
 * Resolve a raw bank-style string to a payee: exact alias (case-insensitive), then exact name, else null.
 * Pass a transaction when resolving inside a write so it sees the same snapshot.
 */
export async function resolvePayee(q: Queryable, householdId: string, rawName: string): Promise<PayeeRow | null> {
  const needle = rawName.trim();
  if (!needle) return null;

  const [viaAlias] = await q
    .select({ payee })
    .from(payeeAlias)
    .innerJoin(payee, eq(payee.id, payeeAlias.payeeId))
    .where(
      and(
        eq(payeeAlias.householdId, householdId),
        sql`lower(${payeeAlias.alias}) = lower(${needle})`,
        eq(payee.householdId, householdId),
        isNull(payee.deletedAt),
      ),
    )
    .limit(1);
  if (viaAlias) return viaAlias.payee;

  const [byName] = await q
    .select()
    .from(payee)
    .where(and(eq(payee.householdId, householdId), isNull(payee.deletedAt), eq(payee.name, needle)))
    .limit(1);
  return byName ?? null;
}
