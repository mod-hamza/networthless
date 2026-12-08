import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { category } from "@/db/schema/categorization";
import { project } from "@/db/schema/shared";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Invalid date");
const minorIn = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v));
const currencyCode = z
  .string()
  .trim()
  .length(3)
  .transform((v) => v.toUpperCase());

const fields = {
  name: z.string().trim().min(1).max(80),
  startDate: dateStr.nullable().optional(),
  endDate: dateStr.nullable().optional(),
  budgetAmount: minorIn.nullable().optional(),
  budgetCurrency: currencyCode.nullable().optional(),
  /** DECISIONS 4: project spend counts toward normal budgets unless this is set. */
  excludeFromBudgets: z.boolean().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
};

function checkShape(v: { startDate?: string | null; endDate?: string | null; budgetAmount?: bigint | null; budgetCurrency?: string | null }) {
  if (v.startDate && v.endDate && v.endDate < v.startDate) throw new ValidationError("End date is before start date");
  if (v.budgetAmount != null && !v.budgetCurrency) throw new ValidationError("Budget needs a currency");
}

async function loadProject(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(project)
    .where(and(eq(project.id, id), eq(project.householdId, ctx.householdId), isNull(project.deletedAt)));
  if (!row) throw new NotFoundError("Project not found");
  return row;
}

export const createProject = defineService({
  name: "project.create",
  action: "project.create",
  write: true,
  input: z.object(fields),
  async handler(ctx, input, tx, { record }) {
    checkShape(input);
    const [row] = await tx
      .insert(project)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        budgetAmount: input.budgetAmount ?? null,
        budgetCurrency: input.budgetAmount != null ? (input.budgetCurrency ?? null) : null,
        excludeFromBudgets: input.excludeFromBudgets ?? false,
        notes: input.notes ?? null,
      })
      .returning();
    await record("project", row.id, "create", null, row);
    return row;
  },
});

export const updateProject = defineService({
  name: "project.update",
  action: "project.update",
  write: true,
  input: z.object({ id: z.uuid(), ...fields, name: fields.name.optional(), archived: z.boolean().optional() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadProject(tx, ctx, input.id);
    const merged = {
      startDate: input.startDate === undefined ? before.startDate : input.startDate,
      endDate: input.endDate === undefined ? before.endDate : input.endDate,
      budgetAmount: input.budgetAmount === undefined ? before.budgetAmount : input.budgetAmount,
      budgetCurrency: input.budgetCurrency === undefined ? before.budgetCurrency : input.budgetCurrency,
    };
    checkShape(merged);
    const set: Partial<typeof project.$inferInsert> = { ...merged, updatedAt: new Date() };
    if (merged.budgetAmount == null) {
      set.budgetAmount = null;
      set.budgetCurrency = null;
    }
    if (input.name !== undefined) set.name = input.name;
    if (input.excludeFromBudgets !== undefined) set.excludeFromBudgets = input.excludeFromBudgets;
    if (input.notes !== undefined) set.notes = input.notes;
    if (input.archived !== undefined) set.archived = input.archived;
    const [after] = await tx
      .update(project)
      .set(set)
      .where(and(eq(project.id, input.id), eq(project.householdId, ctx.householdId)))
      .returning();
    await record("project", input.id, "update", before, after);

    // Keep existing tagged splits in step with the toggle. Receivable/settlement rows stay as they are.
    if (input.excludeFromBudgets !== undefined && input.excludeFromBudgets !== before.excludeFromBudgets) {
      await tx
        .update(transactionSplit)
        .set({ excludeFromBudget: input.excludeFromBudgets, updatedAt: new Date() })
        .where(
          and(
            eq(transactionSplit.householdId, ctx.householdId),
            eq(transactionSplit.projectId, input.id),
            sql`coalesce(${transactionSplit.note}, '') not like 'receivable:%'`,
          ),
        );
    }
    return after;
  },
});

export const deleteProject = defineService({
  name: "project.delete",
  action: "project.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadProject(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(project)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(project.id, input.id), eq(project.householdId, ctx.householdId)))
      .returning();
    await record("project", input.id, "delete", before, after);
    return after;
  },
});

export const getProject = defineService({
  name: "project.get",
  action: "project.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    return loadProject(tx, ctx, input.id);
  },
});

/** Owner's real spending on a project: live expense-type splits, receivable rows excluded. Refunds net off. */
function spendWhere(ctx: Context, projectIds: string[]) {
  return and(
    eq(transactionSplit.householdId, ctx.householdId),
    eq(transaction.householdId, ctx.householdId),
    inArray(transactionSplit.projectId, projectIds),
    isNull(transaction.deletedAt),
    eq(transaction.type, "expense"),
    ne(transaction.status, "draft"),
    sql`coalesce(${transactionSplit.note}, '') not like 'receivable:%'`,
  );
}

export const listProjects = defineService({
  name: "project.list",
  action: "project.read",
  write: false,
  input: z.object({ includeArchived: z.boolean().default(false) }),
  async handler(ctx, input, tx) {
    const rows = await tx
      .select()
      .from(project)
      .where(
        and(
          eq(project.householdId, ctx.householdId),
          isNull(project.deletedAt),
          input.includeArchived ? undefined : eq(project.archived, false),
        ),
      )
      .orderBy(desc(project.startDate), asc(project.name));
    if (rows.length === 0) return [];
    const agg = await tx
      .select({
        projectId: transactionSplit.projectId,
        currency: transaction.currency,
        spent: sql<string>`(-coalesce(sum(${transactionSplit.amount}), 0))::text`,
      })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .where(
        spendWhere(
          ctx,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(transactionSplit.projectId, transaction.currency);
    return rows.map((r) => {
      const mine = agg.filter((a) => a.projectId === r.id);
      const spent = BigInt(mine.find((a) => a.currency === r.budgetCurrency)?.spent ?? "0");
      return {
        ...r,
        spent,
        pct: r.budgetAmount && r.budgetAmount > 0n ? Number((spent * 100n) / r.budgetAmount) : 0,
        totals: mine.map((a) => ({ currency: a.currency, spent: BigInt(a.spent) })),
      };
    });
  },
});

export const projectSummary = defineService({
  name: "project.summary",
  action: "project.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const p = await loadProject(tx, ctx, input.id);
    const where = spendWhere(ctx, [p.id]);
    const spent = sql<string>`(-coalesce(sum(${transactionSplit.amount}), 0))::text`;

    const perCurrency = await tx
      .select({ currency: transaction.currency, spent })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .where(where)
      .groupBy(transaction.currency)
      .orderBy(transaction.currency);

    const byCategory = await tx
      .select({
        categoryId: transactionSplit.categoryId,
        name: category.name,
        color: category.color,
        currency: transaction.currency,
        spent,
      })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .leftJoin(category, eq(category.id, transactionSplit.categoryId))
      .where(where)
      .groupBy(transactionSplit.categoryId, category.name, category.color, transaction.currency)
      .orderBy(sql`sum(${transactionSplit.amount}) asc`);

    const byDay = await tx
      .select({ date: transaction.date, currency: transaction.currency, spent })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .where(where)
      .groupBy(transaction.date, transaction.currency)
      .orderBy(transaction.date);

    const budgetSpent = BigInt(perCurrency.find((c) => c.currency === p.budgetCurrency)?.spent ?? "0");
    const budget = p.budgetAmount;
    return {
      project: p,
      budget: budget && p.budgetCurrency ? { amount: budget, currency: p.budgetCurrency } : null,
      spent: budgetSpent,
      remaining: budget ? budget - budgetSpent : null,
      pct: budget && budget > 0n ? Number((budgetSpent * 100n) / budget) : 0,
      perCurrency: perCurrency.map((c) => ({ currency: c.currency, spent: BigInt(c.spent) })),
      byCategory: byCategory.map((c) => ({
        categoryId: c.categoryId,
        name: c.name ?? "Uncategorized",
        color: c.color,
        currency: c.currency,
        spent: BigInt(c.spent),
      })),
      byDay: byDay.map((d) => ({ date: d.date, currency: d.currency, spent: BigInt(d.spent) })),
    };
  },
});
