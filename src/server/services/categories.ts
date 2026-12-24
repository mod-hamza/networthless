import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { budgetAllocation, budgetCategory, budgetMove, budgetPeriodSnapshot } from "@/db/schema/budgets";
import { CATEGORY_TYPES, categorizationFeedback, category, payee } from "@/db/schema/categorization";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { STARTER_CATEGORIES } from "../starter-categories";

/** Audit snapshots are jsonb; bigint money columns must be stringified first. */
const snap = (v: unknown) =>
  v == null ? null : JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)));
const audit =
  (rec: Helpers["record"]): Helpers["record"] =>
  (entity, entityId, op, before, after) =>
    rec(entity, entityId, op, snap(before), snap(after));

type CategoryRow = typeof category.$inferSelect;

/** Household-scoped, live (not soft-deleted) category lookup. Cross-household ids look missing. */
async function loadCategory(tx: Tx, ctx: Context, id: string): Promise<CategoryRow> {
  const [row] = await tx
    .select()
    .from(category)
    .where(and(eq(category.id, id), eq(category.householdId, ctx.householdId), isNull(category.deletedAt)));
  if (!row) throw new NotFoundError("Category not found");
  return row;
}

/** Sibling names are unique per parent (case-insensitive), archived siblings included. */
async function assertUniqueName(
  tx: Tx,
  householdId: string,
  parentId: string | null,
  name: string,
  excludeId?: string,
) {
  const [dup] = await tx
    .select({ id: category.id })
    .from(category)
    .where(
      and(
        eq(category.householdId, householdId),
        parentId ? eq(category.parentId, parentId) : isNull(category.parentId),
        isNull(category.deletedAt),
        sql`lower(${category.name}) = lower(${name})`,
        excludeId ? ne(category.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (dup) throw new ConflictError(`"${name}" already exists at this level`);
}

async function nextSortOrder(tx: Tx, householdId: string, parentId: string | null): Promise<number> {
  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${category.sortOrder}), -1)::int` })
    .from(category)
    .where(
      and(
        eq(category.householdId, householdId),
        parentId ? eq(category.parentId, parentId) : isNull(category.parentId),
        isNull(category.deletedAt),
      ),
    );
  return (row?.max ?? -1) + 1;
}

export const createCategory = defineService({
  name: "category.create",
  action: "category.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1).max(80),
    parentId: z.uuid().nullish(),
    type: z.enum(CATEGORY_TYPES).optional(),
    color: z.string().trim().max(32).nullish(),
    icon: z.string().trim().max(40).nullish(),
  }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    let type = input.type;
    if (input.parentId) {
      const parent = await loadCategory(tx, ctx, input.parentId);
      // Max depth is two: a subcategory cannot have children of its own.
      if (parent.parentId) throw new ValidationError("Categories nest two levels at most");
      if (input.type && input.type !== parent.type) throw new ValidationError("Subcategory must match parent type");
      type = parent.type;
    }
    if (!type) throw new ValidationError("Category type is required");

    await assertUniqueName(tx, ctx.householdId, input.parentId ?? null, input.name);
    const sortOrder = await nextSortOrder(tx, ctx.householdId, input.parentId ?? null);

    const [row] = await tx
      .insert(category)
      .values({
        householdId: ctx.householdId,
        parentId: input.parentId ?? null,
        name: input.name,
        type,
        color: input.color ?? null,
        icon: input.icon ?? null,
        sortOrder,
      })
      .returning();
    await record("category", row.id, "create", null, row);
    return row;
  },
});

export const updateCategory = defineService({
  name: "category.update",
  action: "category.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(80).optional(),
    color: z.string().trim().max(32).nullish(),
    icon: z.string().trim().max(40).nullish(),
  }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const before = await loadCategory(tx, ctx, input.id);
    if (input.name !== undefined && input.name.toLowerCase() !== before.name.toLowerCase()) {
      await assertUniqueName(tx, ctx.householdId, before.parentId, input.name, before.id);
    }
    const patch = Object.fromEntries(Object.entries(input).filter(([k, v]) => k !== "id" && v !== undefined));
    if (Object.keys(patch).length === 0) return before;

    const [after] = await tx
      .update(category)
      .set(patch)
      .where(and(eq(category.id, before.id), eq(category.householdId, ctx.householdId)))
      .returning();
    await record("category", before.id, "update", before, after);
    return after;
  },
});

export const reorderCategories = defineService({
  name: "category.reorder",
  action: "category.reorder",
  write: true,
  input: z.object({
    ids: z
      .array(z.uuid())
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate category ids"),
  }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const rows = await tx
      .select()
      .from(category)
      .where(
        and(
          inArray(category.id, input.ids),
          eq(category.householdId, ctx.householdId),
          isNull(category.deletedAt),
        ),
      );
    if (rows.length !== input.ids.length) throw new NotFoundError("Category not found");
    const parents = new Set(rows.map((r) => r.parentId ?? null));
    if (parents.size > 1) throw new ValidationError("Reorder only categories at the same level");

    const byId = new Map(rows.map((r) => [r.id, r]));
    const updated: CategoryRow[] = [];
    for (const [index, id] of input.ids.entries()) {
      const before = byId.get(id)!;
      if (before.sortOrder === index) continue;
      const [after] = await tx
        .update(category)
        .set({ sortOrder: index })
        .where(and(eq(category.id, id), eq(category.householdId, ctx.householdId)))
        .returning();
      await record("category", id, "update", before, after);
      updated.push(after);
    }
    return { updated: updated.length };
  },
});

export const archiveCategory = defineService({
  name: "category.archive",
  action: "category.archive",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const before = await loadCategory(tx, ctx, input.id);
    if (before.isSystem) throw new ValidationError("System categories cannot be archived");
    if (before.archived) return before;

    // Archiving a parent archives its live subcategories too, so the tree stays consistent.
    const children = await tx
      .select()
      .from(category)
      .where(
        and(
          eq(category.parentId, before.id),
          eq(category.householdId, ctx.householdId),
          isNull(category.deletedAt),
          eq(category.archived, false),
        ),
      );
    for (const child of children) {
      const [after] = await tx
        .update(category)
        .set({ archived: true })
        .where(and(eq(category.id, child.id), eq(category.householdId, ctx.householdId)))
        .returning();
      await record("category", child.id, "update", child, after);
    }

    const [after] = await tx
      .update(category)
      .set({ archived: true })
      .where(and(eq(category.id, before.id), eq(category.householdId, ctx.householdId)))
      .returning();
    await record("category", before.id, "update", before, after);
    return after;
  },
});

export const mergeCategories = defineService({
  name: "category.merge",
  action: "category.merge",
  write: true,
  input: z
    .object({ sourceId: z.uuid(), targetId: z.uuid() })
    .refine((d) => d.sourceId !== d.targetId, "Cannot merge a category into itself"),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const hh = ctx.householdId;
    const source = await loadCategory(tx, ctx, input.sourceId);
    const target = await loadCategory(tx, ctx, input.targetId);
    if (source.type !== target.type) throw new ValidationError("Categories must share a type to merge");
    if (target.archived) throw new ValidationError("Target category is archived");
    if (source.isSystem) throw new ValidationError("System categories cannot be merged");

    // 1. Subcategories of the source move under the target, keeping max depth two.
    const sourceChildren = await tx
      .select()
      .from(category)
      .where(and(eq(category.parentId, source.id), eq(category.householdId, hh), isNull(category.deletedAt)));
    if (sourceChildren.length > 0) {
      if (target.parentId) throw new ValidationError("Cannot merge a category with subcategories into a subcategory");
      for (const child of sourceChildren) {
        await assertUniqueName(tx, hh, target.id, child.name, child.id);
        const [after] = await tx
          .update(category)
          .set({ parentId: target.id })
          .where(and(eq(category.id, child.id), eq(category.householdId, hh)))
          .returning();
        await record("category", child.id, "update", child, after);
      }
    }

    // 2. Transaction splits point at the target.
    const splits = await tx
      .select()
      .from(transactionSplit)
      .where(and(eq(transactionSplit.categoryId, source.id), eq(transactionSplit.householdId, hh)));
    for (const s of splits) {
      const [after] = await tx
        .update(transactionSplit)
        .set({ categoryId: target.id })
        .where(and(eq(transactionSplit.id, s.id), eq(transactionSplit.householdId, hh)))
        .returning();
      await record("transaction_split", s.id, "update", s, after);
    }

    // 3. Payee default categories.
    const payees = await tx
      .select()
      .from(payee)
      .where(and(eq(payee.defaultCategoryId, source.id), eq(payee.householdId, hh)));
    for (const p of payees) {
      const [after] = await tx
        .update(payee)
        .set({ defaultCategoryId: target.id })
        .where(and(eq(payee.id, p.id), eq(payee.householdId, hh)))
        .returning();
      await record("payee", p.id, "update", p, after);
    }

    // 3b. Learned categorizations. Unique per (feature, category): when the target already has the
    //     feature, sum the counts and drop the source row; otherwise repoint it.
    const feedback = await tx
      .select()
      .from(categorizationFeedback)
      .where(and(eq(categorizationFeedback.categoryId, source.id), eq(categorizationFeedback.householdId, hh)));
    for (const f of feedback) {
      const [existing] = await tx
        .select()
        .from(categorizationFeedback)
        .where(
          and(
            eq(categorizationFeedback.householdId, hh),
            eq(categorizationFeedback.feature, f.feature),
            eq(categorizationFeedback.categoryId, target.id),
          ),
        );
      if (!existing) {
        const [after] = await tx
          .update(categorizationFeedback)
          .set({ categoryId: target.id, updatedAt: new Date() })
          .where(and(eq(categorizationFeedback.id, f.id), eq(categorizationFeedback.householdId, hh)))
          .returning();
        await record("categorization_feedback", f.id, "update", f, after);
        continue;
      }
      const [merged] = await tx
        .update(categorizationFeedback)
        .set({
          count: existing.count + f.count,
          lastCorrectedAt: f.lastCorrectedAt > existing.lastCorrectedAt ? f.lastCorrectedAt : existing.lastCorrectedAt,
          payeeId: existing.payeeId ?? f.payeeId,
          updatedAt: new Date(),
        })
        .where(and(eq(categorizationFeedback.id, existing.id), eq(categorizationFeedback.householdId, hh)))
        .returning();
      await record("categorization_feedback", existing.id, "update", existing, merged);
      await tx
        .delete(categorizationFeedback)
        .where(and(eq(categorizationFeedback.id, f.id), eq(categorizationFeedback.householdId, hh)));
      await record("categorization_feedback", f.id, "delete", f, null);
    }

    // 4. Budgets. budget_category is unique per (budget, category), so when the target
    //    already sits in the same budget, fold the source's allocations and moves into it.
    const sourceBudgetCats = await tx
      .select()
      .from(budgetCategory)
      .where(and(eq(budgetCategory.categoryId, source.id), eq(budgetCategory.householdId, hh)));
    for (const sbc of sourceBudgetCats) {
      const [existing] = await tx
        .select()
        .from(budgetCategory)
        .where(
          and(
            eq(budgetCategory.budgetId, sbc.budgetId),
            eq(budgetCategory.categoryId, target.id),
            eq(budgetCategory.householdId, hh),
          ),
        );

      let dest: typeof budgetCategory.$inferSelect;
      if (!existing) {
        const [after] = await tx
          .update(budgetCategory)
          .set({ categoryId: target.id })
          .where(and(eq(budgetCategory.id, sbc.id), eq(budgetCategory.householdId, hh)))
          .returning();
        await record("budget_category", sbc.id, "update", sbc, after);
        continue;
      } else if (existing.deletedAt) {
        const [restored] = await tx
          .update(budgetCategory)
          .set({ deletedAt: null })
          .where(and(eq(budgetCategory.id, existing.id), eq(budgetCategory.householdId, hh)))
          .returning();
        await record("budget_category", existing.id, "restore", existing, restored);
        dest = restored;
      } else {
        dest = existing;
      }

      const allocs = await tx
        .select()
        .from(budgetAllocation)
        .where(and(eq(budgetAllocation.budgetCategoryId, sbc.id), eq(budgetAllocation.householdId, hh)));
      for (const a of allocs) {
        const [clash] = await tx
          .select()
          .from(budgetAllocation)
          .where(
            and(
              eq(budgetAllocation.budgetCategoryId, dest.id),
              eq(budgetAllocation.periodStart, a.periodStart),
              eq(budgetAllocation.householdId, hh),
            ),
          );
        if (!clash) {
          const [after] = await tx
            .update(budgetAllocation)
            .set({ budgetCategoryId: dest.id })
            .where(and(eq(budgetAllocation.id, a.id), eq(budgetAllocation.householdId, hh)))
            .returning();
          await record("budget_allocation", a.id, "update", a, after);
        } else {
          const [sumAfter] = await tx
            .update(budgetAllocation)
            .set({ amount: clash.amount + a.amount })
            .where(and(eq(budgetAllocation.id, clash.id), eq(budgetAllocation.householdId, hh)))
            .returning();
          await record("budget_allocation", clash.id, "update", clash, sumAfter);
          const [zeroed] = await tx
            .update(budgetAllocation)
            .set({ amount: BigInt(0) })
            .where(and(eq(budgetAllocation.id, a.id), eq(budgetAllocation.householdId, hh)))
            .returning();
          await record("budget_allocation", a.id, "update", a, zeroed);
        }
      }

      const moves = await tx
        .select()
        .from(budgetMove)
        .where(
          and(
            eq(budgetMove.householdId, hh),
            or(eq(budgetMove.fromBudgetCategoryId, sbc.id), eq(budgetMove.toBudgetCategoryId, sbc.id)),
          ),
        );
      for (const m of moves) {
        const patch: Partial<typeof budgetMove.$inferInsert> = {};
        if (m.fromBudgetCategoryId === sbc.id) patch.fromBudgetCategoryId = dest.id;
        if (m.toBudgetCategoryId === sbc.id) patch.toBudgetCategoryId = dest.id;
        const [after] = await tx
          .update(budgetMove)
          .set(patch)
          .where(and(eq(budgetMove.id, m.id), eq(budgetMove.householdId, hh)))
          .returning();
        await record("budget_move", m.id, "update", m, after);
      }

      // Snapshots are a cache: mark both sides stale so they rebuild.
      const snaps = await tx
        .select()
        .from(budgetPeriodSnapshot)
        .where(
          and(
            eq(budgetPeriodSnapshot.householdId, hh),
            or(eq(budgetPeriodSnapshot.budgetCategoryId, sbc.id), eq(budgetPeriodSnapshot.budgetCategoryId, dest.id)),
          ),
        );
      for (const sn of snaps) {
        if (sn.stale) continue;
        const [after] = await tx
          .update(budgetPeriodSnapshot)
          .set({ stale: true })
          .where(and(eq(budgetPeriodSnapshot.id, sn.id), eq(budgetPeriodSnapshot.householdId, hh)))
          .returning();
        await record("budget_period_snapshot", sn.id, "update", sn, after);
      }

      const [sourceBcAfter] = await tx
        .update(budgetCategory)
        .set({ deletedAt: new Date() })
        .where(and(eq(budgetCategory.id, sbc.id), eq(budgetCategory.householdId, hh)))
        .returning();
      await record("budget_category", sbc.id, "delete", sbc, sourceBcAfter);
    }

    // 5. Archive the source (never hard-delete).
    const [archived] = await tx
      .update(category)
      .set({ archived: true })
      .where(and(eq(category.id, source.id), eq(category.householdId, hh)))
      .returning();
    await record("category", source.id, "update", source, archived);

    return { sourceId: source.id, targetId: target.id, splitsMoved: splits.length };
  },
});

export const listCategoryTree = defineService({
  name: "category.listTree",
  action: "category.read",
  write: false,
  input: z.object({
    includeArchived: z.boolean().default(false),
    type: z.enum(CATEGORY_TYPES).optional(),
  }),
  async handler(ctx, input, tx) {
    const rows = await tx
      .select()
      .from(category)
      .where(
        and(
          eq(category.householdId, ctx.householdId),
          isNull(category.deletedAt),
          input.includeArchived ? undefined : eq(category.archived, false),
          input.type ? eq(category.type, input.type) : undefined,
        ),
      )
      .orderBy(asc(category.sortOrder), asc(category.name));

    // usageCount = splits on live transactions that point at this category.
    const usage = await tx
      .select({ categoryId: transactionSplit.categoryId, count: sql<number>`count(*)::int` })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .where(and(eq(transactionSplit.householdId, ctx.householdId), isNull(transaction.deletedAt)))
      .groupBy(transactionSplit.categoryId);
    const usageById = new Map(usage.map((u) => [u.categoryId, u.count]));

    type Node = CategoryRow & { usageCount: number; children: Node[] };
    const nodes = new Map<string, Node>();
    for (const r of rows) {
      nodes.set(r.id, { ...r, usageCount: usageById.get(r.id) ?? 0, children: [] });
    }
    const roots: Node[] = [];
    for (const node of nodes.values()) {
      const parent = node.parentId ? nodes.get(node.parentId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return roots;
  },
});

export const applyStarterTemplate = defineService({
  name: "category.applyStarterTemplate",
  action: "category.create",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const hh = ctx.householdId;
    // Names are checked against every live category, archived included, so re-running adds nothing.
    const existing = await tx
      .select({ id: category.id, name: category.name, parentId: category.parentId })
      .from(category)
      .where(and(eq(category.householdId, hh), isNull(category.deletedAt)));
    const rootIdByName = new Map(existing.filter((e) => !e.parentId).map((e) => [e.name.toLowerCase(), e.id]));
    const childKeys = new Set(
      existing.filter((e) => e.parentId).map((e) => `${e.parentId}|${e.name.toLowerCase()}`),
    );

    let created = 0;
    for (const [i, starter] of STARTER_CATEGORIES.entries()) {
      let parentId = rootIdByName.get(starter.name.toLowerCase());
      if (!parentId) {
        const [row] = await tx
          .insert(category)
          .values({
            householdId: hh,
            name: starter.name,
            type: starter.type,
            color: starter.color,
            sortOrder: i,
          })
          .returning();
        await record("category", row.id, "create", null, row);
        parentId = row.id;
        rootIdByName.set(starter.name.toLowerCase(), parentId);
        created += 1;
      }
      for (const [j, childName] of starter.children.entries()) {
        if (childKeys.has(`${parentId}|${childName.toLowerCase()}`)) continue;
        const [row] = await tx
          .insert(category)
          .values({
            householdId: hh,
            parentId,
            name: childName,
            type: starter.type,
            color: starter.color,
            sortOrder: j,
          })
          .returning();
        await record("category", row.id, "create", null, row);
        childKeys.add(`${parentId}|${childName.toLowerCase()}`);
        created += 1;
      }
    }
    return { created };
  },
});
