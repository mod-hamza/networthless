import { and, asc, eq, gte, inArray, isNull, lte, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { budget, budgetAllocation, budgetCategory, budgetMove, budgetPeriodSnapshot } from "@/db/schema/budgets";
import { BUDGET_METHODS, BUDGET_PERIOD_TYPES, ROLLOVER_MODES } from "@/db/schema/budgets";
import { category } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { currency as currencyTable } from "@/db/schema/money";
import { project } from "@/db/schema/shared";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import { todayInTz } from "@/lib/dates";
import { addDays, addMonths, parseDate, weekday } from "@/lib/engine/cal";
import { sinkingFundSuggestion } from "@/lib/engine/goals";
import { periodContaining, periodIndexOf, type PeriodRange, type PeriodSpec } from "@/lib/engine/periods";
import { computeBudget, unassigned, type CategoryLine, type RolloverMode } from "@/lib/engine/rollover";
import type { Context } from "../context";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

const MAX_PERIODS = 600;
const ZERO_LINE = (): CategoryLine => ({ allocated: 0n, carriedIn: 0n, movesIn: 0n, movesOut: 0n, spent: 0n, available: 0n });

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const minorAmount = z.coerce.bigint();
const nonNegative = minorAmount.refine((v) => v >= 0n, "Amount cannot be negative");
const positive = minorAmount.refine((v) => v > 0n, "Amount must be positive");

type BudgetRow = typeof budget.$inferSelect;
type HouseholdInfo = { baseCurrency: string; timezone: string; firstDayOfWeek: number };

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function loadHousehold(tx: Tx, householdId: string): Promise<HouseholdInfo> {
  const [h] = await tx
    .select({ baseCurrency: household.baseCurrency, timezone: household.timezone, firstDayOfWeek: household.firstDayOfWeek })
    .from(household)
    .where(and(eq(household.id, householdId), isNull(household.deletedAt)));
  if (!h) throw new NotFoundError("Household not found");
  return h;
}

async function loadBudget(tx: Tx, ctx: Context, budgetId: string): Promise<BudgetRow> {
  const [b] = await tx
    .select()
    .from(budget)
    .where(and(eq(budget.id, budgetId), eq(budget.householdId, ctx.householdId), isNull(budget.deletedAt)));
  if (!b) throw new NotFoundError("Budget not found");
  return b;
}

function specOf(b: Pick<BudgetRow, "periodType" | "periodAnchor" | "periodAnchorDay" | "rangeEnd">, h: Pick<HouseholdInfo, "firstDayOfWeek">): PeriodSpec {
  switch (b.periodType) {
    case "monthly":
      return { type: "monthly" };
    case "custom_day": {
      const day = b.periodAnchorDay ?? (b.periodAnchor ? parseDate(b.periodAnchor).d : 1);
      return { type: "custom_day", day };
    }
    case "weekly":
      return { type: "weekly", firstDayOfWeek: b.periodAnchor ? weekday(b.periodAnchor) : h.firstDayOfWeek };
    case "biweekly":
      if (!b.periodAnchor) throw new ValidationError("Biweekly budget needs an anchor date");
      return { type: "biweekly", anchor: b.periodAnchor };
    case "custom_range":
      if (!b.periodAnchor || !b.rangeEnd) throw new ValidationError("Custom range budget needs a start and end date");
      return { type: "custom_range", start: b.periodAnchor, end: b.rangeEnd };
  }
}

function nextPeriod(spec: PeriodSpec, p: PeriodRange): PeriodRange {
  return periodContaining(spec, addDays(p.end, 1));
}

/** Periods from the one containing `firstDate` up to and including the one starting at `targetStart`. */
function periodsThrough(spec: PeriodSpec, firstDate: string, targetStart: string): PeriodRange[] {
  let cur = periodContaining(spec, firstDate);
  if (spec.type === "custom_range") return [cur];
  const out: PeriodRange[] = [];
  while (cur.start <= targetStart) {
    out.push(cur);
    if (out.length > MAX_PERIODS) throw new ConflictError("Too many periods since the first allocation");
    cur = nextPeriod(spec, cur);
  }
  return out;
}

function countPeriodsUntil(spec: PeriodSpec, fromDate: string, until: string): number {
  if (spec.type === "custom_range") return 0;
  let cur = periodContaining(spec, fromDate);
  let n = 0;
  while (cur.start <= until && n < MAX_PERIODS) {
    n++;
    cur = nextPeriod(spec, cur);
  }
  return n;
}

function divHalfEven(a: bigint, b: bigint): bigint {
  const neg = a < 0n !== b < 0n;
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  let q = x / y;
  const r2 = (x % y) * 2n;
  if (r2 > y || (r2 === y && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

/** Half-even rounding of a numeric SQL expression to an integer. */
function halfEven(x: SQL): SQL {
  return sql`(case when abs((${x}) - trunc(${x})) = 0.5 then 2 * round((${x}) / 2) else round(${x}) end)`;
}

/** Spend per (category, date) in budget currency: expense positive, refunds net negative. */
async function fetchSpend(
  tx: Tx,
  householdId: string,
  budgetCurrency: string,
  categoryIds: string[],
  from: string,
  to: string,
): Promise<{ categoryId: string; date: string; amount: bigint }[]> {
  if (categoryIds.length === 0) return [];
  const raw = sql`(case when ${transaction.currency} = ${budgetCurrency} or ${transaction.amount} = 0
      then ${transactionSplit.amount}::numeric
      else ${transactionSplit.amount}::numeric * ${transaction.amountBase}::numeric / ${transaction.amount}::numeric end)`;
  const res = await tx
    .select({
      categoryId: transactionSplit.categoryId,
      date: transaction.date,
      amount: sql<string>`coalesce(sum(-${halfEven(raw)}), 0)::text`,
    })
    .from(transactionSplit)
    .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
    .leftJoin(project, eq(project.id, sql`coalesce(${transactionSplit.projectId}, ${transaction.projectId})`))
    .where(
      and(
        eq(transactionSplit.householdId, householdId),
        eq(transaction.householdId, householdId),
        isNull(transaction.deletedAt),
        inArray(transaction.status, ["pending", "cleared"]),
        ne(transaction.type, "transfer"),
        eq(transactionSplit.excludeFromBudget, false),
        sql`${project.excludeFromBudgets} is not true`,
        inArray(transactionSplit.categoryId, categoryIds),
        gte(transaction.date, from),
        lte(transaction.date, to),
      ),
    )
    .groupBy(transactionSplit.categoryId, transaction.date);
  return res.map((r) => ({ categoryId: r.categoryId!, date: r.date, amount: BigInt(r.amount) }));
}

async function fetchIncome(tx: Tx, householdId: string, budgetCurrency: string, from: string, to: string): Promise<bigint> {
  const [r] = await tx
    .select({
      total: sql<string>`coalesce(sum(case when ${transaction.currency} = ${budgetCurrency} then ${transaction.amount} else ${transaction.amountBase} end), 0)::text`,
    })
    .from(transaction)
    .where(
      and(
        eq(transaction.householdId, householdId),
        isNull(transaction.deletedAt),
        eq(transaction.type, "income"),
        inArray(transaction.status, ["pending", "cleared"]),
        gte(transaction.date, from),
        lte(transaction.date, to),
      ),
    );
  return BigInt(r?.total ?? "0");
}

async function deleteSnapshots(tx: Tx, householdId: string, budgetId: string, fromPeriodStart: string | null) {
  const cats = tx.select({ id: budgetCategory.id }).from(budgetCategory).where(and(eq(budgetCategory.budgetId, budgetId), eq(budgetCategory.householdId, householdId)));
  await tx
    .delete(budgetPeriodSnapshot)
    .where(
      and(
        eq(budgetPeriodSnapshot.householdId, householdId),
        inArray(budgetPeriodSnapshot.budgetCategoryId, cats),
        fromPeriodStart ? gte(budgetPeriodSnapshot.periodStart, fromPeriodStart) : undefined,
      ),
    );
}

/**
 * Drop cached snapshots affected by a change dated `fromDate` (a transaction add/edit/delete/backdate).
 * Call from the transactions service inside its transaction. Cheap no-op when there are no snapshots.
 */
export async function invalidateBudgetSnapshots(tx: Tx, householdId: string, fromDate: string): Promise<void> {
  const h = await loadHousehold(tx, householdId);
  const budgets = await tx.select().from(budget).where(and(eq(budget.householdId, householdId), isNull(budget.deletedAt)));
  for (const b of budgets) {
    let start: string;
    try {
      start = periodContaining(specOf(b, h), fromDate).start;
    } catch {
      start = "0001-01-01";
    }
    await deleteSnapshots(tx, householdId, b.id, start);
  }
}

// ---------------------------------------------------------------------------
// budget CRUD
// ---------------------------------------------------------------------------

const periodFields = {
  periodType: z.enum(BUDGET_PERIOD_TYPES),
  periodAnchor: dateStr.nullish(),
  periodAnchorDay: z.number().int().min(1).max(31).nullish(),
  rangeEnd: dateStr.nullish(),
};

function checkPeriodFields(f: { periodType: BudgetRow["periodType"]; periodAnchor?: string | null; periodAnchorDay?: number | null; rangeEnd?: string | null }) {
  if (f.periodType === "biweekly" && !f.periodAnchor) throw new ValidationError("Biweekly budget needs an anchor date");
  if (f.periodType === "custom_day" && !f.periodAnchor && !f.periodAnchorDay) throw new ValidationError("Custom day budget needs an anchor date or day");
  if (f.periodType === "custom_range") {
    if (!f.periodAnchor || !f.rangeEnd) throw new ValidationError("Custom range budget needs a start and end date");
    if (f.rangeEnd < f.periodAnchor) throw new ValidationError("Range end is before start");
  }
}

async function assertCurrency(tx: Tx, code: string) {
  const [c] = await tx.select({ code: currencyTable.code }).from(currencyTable).where(eq(currencyTable.code, code));
  if (!c) throw new ValidationError("Unknown currency");
}

async function hasPlanData(tx: Tx, householdId: string, budgetId: string): Promise<boolean> {
  const [a] = await tx
    .select({ id: budgetAllocation.id })
    .from(budgetAllocation)
    .innerJoin(budgetCategory, eq(budgetCategory.id, budgetAllocation.budgetCategoryId))
    .where(and(eq(budgetCategory.budgetId, budgetId), eq(budgetAllocation.householdId, householdId)))
    .limit(1);
  if (a) return true;
  const [m] = await tx.select({ id: budgetMove.id }).from(budgetMove).where(and(eq(budgetMove.budgetId, budgetId), eq(budgetMove.householdId, householdId))).limit(1);
  return !!m;
}

async function clearOtherDefaults(tx: Tx, ctx: Context, exceptId: string, record: (e: string, id: string, op: "update", b: unknown, a: unknown) => Promise<void>) {
  const others = await tx
    .select()
    .from(budget)
    .where(and(eq(budget.householdId, ctx.householdId), isNull(budget.deletedAt), eq(budget.isDefault, true), ne(budget.id, exceptId)));
  for (const o of others) {
    const [after] = await tx.update(budget).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(budget.id, o.id), eq(budget.householdId, ctx.householdId))).returning();
    await record("budget", o.id, "update", o, after);
  }
}

export const createBudget = defineService({
  name: "budget.create",
  action: "budget.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1).max(80),
    method: z.enum(BUDGET_METHODS),
    ...periodFields,
    currency: z.string().length(3).toUpperCase().optional(),
    alertThresholds: z.array(z.number().int().min(1).max(1000)).max(10).optional(),
    isDefault: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    checkPeriodFields(input);
    const h = await loadHousehold(tx, ctx.householdId);
    const cur = input.currency ?? h.baseCurrency;
    if (input.currency) await assertCurrency(tx, cur);
    const anchorDay = input.periodType === "custom_day" ? (input.periodAnchorDay ?? parseDate(input.periodAnchor!).d) : null;
    const [row] = await tx
      .insert(budget)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        method: input.method,
        periodType: input.periodType,
        periodAnchor: input.periodAnchor ?? null,
        periodAnchorDay: anchorDay,
        rangeEnd: input.periodType === "custom_range" ? input.rangeEnd! : null,
        currency: cur,
        alertThresholds: input.alertThresholds ?? [80, 100],
        isDefault: input.isDefault ?? false,
      })
      .returning();
    await record("budget", row!.id, "create", null, row);
    if (row!.isDefault) await clearOtherDefaults(tx, ctx, row!.id, record);
    return row!;
  },
});

export const updateBudget = defineService({
  name: "budget.update",
  action: "budget.update",
  write: true,
  input: z.object({
    budgetId: z.uuid(),
    name: z.string().trim().min(1).max(80).optional(),
    method: z.enum(BUDGET_METHODS).optional(),
    periodType: z.enum(BUDGET_PERIOD_TYPES).optional(),
    periodAnchor: dateStr.nullish(),
    periodAnchorDay: z.number().int().min(1).max(31).nullish(),
    rangeEnd: dateStr.nullish(),
    currency: z.string().length(3).toUpperCase().optional(),
    alertThresholds: z.array(z.number().int().min(1).max(1000)).max(10).optional(),
    isDefault: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadBudget(tx, ctx, input.budgetId);
    const periodType = input.periodType ?? before.periodType;
    const periodAnchor = input.periodAnchor === undefined ? before.periodAnchor : input.periodAnchor;
    const rangeEnd = input.rangeEnd === undefined ? before.rangeEnd : input.rangeEnd;
    let periodAnchorDay = input.periodAnchorDay === undefined ? before.periodAnchorDay : input.periodAnchorDay;
    if (periodType === "custom_day" && periodAnchorDay == null && periodAnchor) periodAnchorDay = parseDate(periodAnchor).d;
    if (periodType !== "custom_day") periodAnchorDay = null;
    checkPeriodFields({ periodType, periodAnchor, periodAnchorDay, rangeEnd });

    const periodChanged =
      periodType !== before.periodType || periodAnchor !== before.periodAnchor || periodAnchorDay !== before.periodAnchorDay || (periodType === "custom_range" && rangeEnd !== before.rangeEnd);
    const currencyChanged = input.currency !== undefined && input.currency !== before.currency;
    if (currencyChanged) await assertCurrency(tx, input.currency!);
    if ((periodChanged || currencyChanged) && (await hasPlanData(tx, ctx.householdId, before.id))) {
      throw new ConflictError("Period and currency cannot change once the budget has allocations or moves");
    }

    const patch = {
      name: input.name ?? before.name,
      method: input.method ?? before.method,
      periodType,
      periodAnchor: periodAnchor ?? null,
      periodAnchorDay: periodAnchorDay ?? null,
      rangeEnd: periodType === "custom_range" ? (rangeEnd ?? null) : null,
      currency: input.currency ?? before.currency,
      alertThresholds: input.alertThresholds ?? before.alertThresholds,
      isDefault: input.isDefault ?? before.isDefault,
      updatedAt: new Date(),
    };
    const [after] = await tx.update(budget).set(patch).where(and(eq(budget.id, before.id), eq(budget.householdId, ctx.householdId))).returning();
    await record("budget", before.id, "update", before, after);
    if (after!.isDefault && !before.isDefault) await clearOtherDefaults(tx, ctx, before.id, record);
    if (periodChanged || currencyChanged) await deleteSnapshots(tx, ctx.householdId, before.id, null);
    return after!;
  },
});

export const archiveBudget = defineService({
  name: "budget.archive",
  action: "budget.update",
  write: true,
  input: z.object({ budgetId: z.uuid(), archived: z.boolean().default(true) }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadBudget(tx, ctx, input.budgetId);
    const [after] = await tx
      .update(budget)
      .set({ archived: input.archived, isDefault: input.archived ? false : before.isDefault, updatedAt: new Date() })
      .where(and(eq(budget.id, before.id), eq(budget.householdId, ctx.householdId)))
      .returning();
    await record("budget", before.id, "update", before, after);
    return after!;
  },
});

export const listBudgets = defineService({
  name: "budget.list",
  action: "budget.read",
  write: false,
  input: z.object({ includeArchived: z.boolean().default(false) }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(budget)
      .where(and(eq(budget.householdId, ctx.householdId), isNull(budget.deletedAt), input.includeArchived ? undefined : eq(budget.archived, false)))
      .orderBy(asc(budget.createdAt));
  },
});

// ---------------------------------------------------------------------------
// budget categories, allocations, moves
// ---------------------------------------------------------------------------

async function loadBudgetCategory(tx: Tx, ctx: Context, budgetId: string, categoryId: string) {
  const [bc] = await tx
    .select()
    .from(budgetCategory)
    .where(
      and(
        eq(budgetCategory.householdId, ctx.householdId),
        eq(budgetCategory.budgetId, budgetId),
        eq(budgetCategory.categoryId, categoryId),
        isNull(budgetCategory.deletedAt),
      ),
    );
  if (!bc) throw new NotFoundError("Category is not in this budget");
  return bc;
}

export const setBudgetCategory = defineService({
  name: "budget.setCategory",
  action: "budget.update",
  write: true,
  input: z.object({
    budgetId: z.uuid(),
    categoryId: z.uuid(),
    rolloverMode: z.enum(ROLLOVER_MODES).optional(),
    isSinking: z.boolean().optional(),
    sinkingTargetAmount: positive.nullish(),
    sinkingTargetDate: dateStr.nullish(),
    autoAllocate: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const [cat] = await tx
      .select({ id: category.id })
      .from(category)
      .where(and(eq(category.id, input.categoryId), eq(category.householdId, ctx.householdId), isNull(category.deletedAt)));
    if (!cat) throw new NotFoundError("Category not found");

    const [existing] = await tx
      .select()
      .from(budgetCategory)
      .where(and(eq(budgetCategory.householdId, ctx.householdId), eq(budgetCategory.budgetId, b.id), eq(budgetCategory.categoryId, input.categoryId)));

    const pick = <K extends keyof typeof input, T>(k: K, cur: T | undefined, dflt: T): T => (input[k] !== undefined ? (input[k] as unknown as T) : (cur ?? dflt));
    let rolloverMode: RolloverMode = pick("rolloverMode", existing?.deletedAt ? undefined : existing?.rolloverMode, "reset");
    const isSinking = pick("isSinking", existing?.deletedAt ? undefined : existing?.isSinking, false);
    const sinkingTargetAmount = isSinking ? (input.sinkingTargetAmount !== undefined ? input.sinkingTargetAmount : (existing?.sinkingTargetAmount ?? null)) : null;
    const sinkingTargetDate = isSinking ? (input.sinkingTargetDate !== undefined ? input.sinkingTargetDate : (existing?.sinkingTargetDate ?? null)) : null;
    const autoAllocate = pick("autoAllocate", existing?.deletedAt ? undefined : existing?.autoAllocate, false);
    if (isSinking && (!sinkingTargetAmount || !sinkingTargetDate)) throw new ValidationError("Sinking fund needs a target amount and date");
    if (isSinking && rolloverMode === "reset") rolloverMode = "carry_surplus";

    const values = { rolloverMode, isSinking, sinkingTargetAmount, sinkingTargetDate, autoAllocate, updatedAt: new Date() };
    if (!existing) {
      const [row] = await tx.insert(budgetCategory).values({ householdId: ctx.householdId, budgetId: b.id, categoryId: input.categoryId, ...values }).returning();
      await record("budget_category", row!.id, "create", null, row);
      await deleteSnapshots(tx, ctx.householdId, b.id, null);
      return row!;
    }
    const [row] = await tx
      .update(budgetCategory)
      .set({ ...values, deletedAt: null })
      .where(and(eq(budgetCategory.id, existing.id), eq(budgetCategory.householdId, ctx.householdId)))
      .returning();
    await record("budget_category", existing.id, existing.deletedAt ? "restore" : "update", existing, row);
    await deleteSnapshots(tx, ctx.householdId, b.id, null);
    return row!;
  },
});

export const removeBudgetCategory = defineService({
  name: "budget.removeCategory",
  action: "budget.update",
  write: true,
  input: z.object({ budgetId: z.uuid(), categoryId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const bc = await loadBudgetCategory(tx, ctx, b.id, input.categoryId);
    const [after] = await tx
      .update(budgetCategory)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(budgetCategory.id, bc.id), eq(budgetCategory.householdId, ctx.householdId)))
      .returning();
    await record("budget_category", bc.id, "delete", bc, after);
    await deleteSnapshots(tx, ctx.householdId, b.id, null);
    return after!;
  },
});

export const setAllocation = defineService({
  name: "budget.setAllocation",
  action: "budget.update",
  write: true,
  input: z.object({ budgetId: z.uuid(), categoryId: z.uuid(), periodStart: dateStr, amount: nonNegative }),
  async handler(ctx, input, tx, { record }) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    const bc = await loadBudgetCategory(tx, ctx, b.id, input.categoryId);
    const periodStart = periodContaining(specOf(b, h), input.periodStart).start;
    const [existing] = await tx
      .select()
      .from(budgetAllocation)
      .where(and(eq(budgetAllocation.householdId, ctx.householdId), eq(budgetAllocation.budgetCategoryId, bc.id), eq(budgetAllocation.periodStart, periodStart)));
    let row;
    if (existing) {
      [row] = await tx
        .update(budgetAllocation)
        .set({ amount: input.amount, updatedAt: new Date() })
        .where(and(eq(budgetAllocation.id, existing.id), eq(budgetAllocation.householdId, ctx.householdId)))
        .returning();
      await record("budget_allocation", existing.id, "update", existing, row);
    } else {
      [row] = await tx
        .insert(budgetAllocation)
        .values({ householdId: ctx.householdId, budgetCategoryId: bc.id, periodStart, amount: input.amount })
        .returning();
      await record("budget_allocation", row!.id, "create", null, row);
    }
    await deleteSnapshots(tx, ctx.householdId, b.id, periodStart);
    return row!;
  },
});

export const moveMoney = defineService({
  name: "budget.move",
  action: "budget.update",
  write: true,
  input: z.object({
    budgetId: z.uuid(),
    periodStart: dateStr,
    fromCategoryId: z.uuid().nullish(),
    toCategoryId: z.uuid().nullish(),
    amount: positive,
    reason: z.string().trim().max(200).nullish(),
  }),
  async handler(ctx, input, tx, { record }) {
    if (!input.fromCategoryId && !input.toCategoryId) throw new ValidationError("A move needs a source or a destination");
    if (input.fromCategoryId === input.toCategoryId) throw new ValidationError("Source and destination are the same");
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    const from = input.fromCategoryId ? await loadBudgetCategory(tx, ctx, b.id, input.fromCategoryId) : null;
    const to = input.toCategoryId ? await loadBudgetCategory(tx, ctx, b.id, input.toCategoryId) : null;
    const periodStart = periodContaining(specOf(b, h), input.periodStart).start;
    const [row] = await tx
      .insert(budgetMove)
      .values({
        householdId: ctx.householdId,
        budgetId: b.id,
        fromBudgetCategoryId: from?.id ?? null,
        toBudgetCategoryId: to?.id ?? null,
        periodStart,
        amount: input.amount,
        reason: input.reason ?? null,
      })
      .returning();
    await record("budget_move", row!.id, "create", null, row);
    await deleteSnapshots(tx, ctx.householdId, b.id, periodStart);
    return row!;
  },
});

/** Live (not reversed) moves of one budget period, newest first, with category names. null side = Unassigned. */
export const listBudgetMoves = defineService({
  name: "budget.listMoves",
  action: "budget.read",
  write: false,
  input: z.object({ budgetId: z.uuid(), periodStart: dateStr.optional() }),
  async handler(ctx, input, tx) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    const spec = specOf(b, h);
    const periodStart = periodContaining(spec, input.periodStart ?? todayInTz(h.timezone)).start;
    const rows = await tx
      .select()
      .from(budgetMove)
      .where(
        and(
          eq(budgetMove.householdId, ctx.householdId),
          eq(budgetMove.budgetId, b.id),
          eq(budgetMove.periodStart, periodStart),
          isNull(budgetMove.reversedAt),
        ),
      )
      .orderBy(sql`${budgetMove.createdAt} desc`, sql`${budgetMove.id} desc`);
    const bcIds = [...new Set(rows.flatMap((m) => [m.fromBudgetCategoryId, m.toBudgetCategoryId]).filter((x): x is string => !!x))];
    const names = new Map<string, string>();
    if (bcIds.length) {
      const bcs = await tx
        .select({ id: budgetCategory.id, name: category.name })
        .from(budgetCategory)
        .innerJoin(category, eq(category.id, budgetCategory.categoryId))
        .where(and(eq(budgetCategory.householdId, ctx.householdId), inArray(budgetCategory.id, bcIds)));
      for (const r of bcs) names.set(r.id, r.name);
    }
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? "Unknown") : "Unassigned");
    return rows.map((m) => ({
      id: m.id,
      periodStart: m.periodStart,
      from: nameOf(m.fromBudgetCategoryId),
      to: nameOf(m.toBudgetCategoryId),
      amount: m.amount,
      reason: m.reason,
      createdAt: m.createdAt,
    }));
  },
});

export const reverseMove = defineService({
  name: "budget.reverseMove",
  action: "budget.update",
  write: true,
  input: z.object({ moveId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [m] = await tx.select().from(budgetMove).where(and(eq(budgetMove.id, input.moveId), eq(budgetMove.householdId, ctx.householdId)));
    if (!m) throw new NotFoundError("Move not found");
    if (m.reversedAt) throw new ConflictError("Move is already reversed");
    const [after] = await tx
      .update(budgetMove)
      .set({ reversedAt: new Date() })
      .where(and(eq(budgetMove.id, m.id), eq(budgetMove.householdId, ctx.householdId)))
      .returning();
    await record("budget_move", m.id, "delete", m, after);
    await deleteSnapshots(tx, ctx.householdId, m.budgetId, m.periodStart);
    return after!;
  },
});

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export type SinkingInfo = { target: bigint; targetDate: string; saved: bigint; periodsRemaining: number; suggested: bigint };
export type CategoryStatus = CategoryLine & {
  categoryId: string;
  budgetCategoryId: string;
  name: string;
  rolloverMode: RolloverMode;
  /** Whole percent of (allocated + carriedIn + movesIn - movesOut) spent. */
  pct: number;
  sinking: SinkingInfo | null;
  autoAllocate: boolean;
};

function pctOf(spent: bigint, base: bigint): number {
  // Carried-over deficits can wipe out the whole period: that is over budget, not merely full.
  if (base <= 0n) return spent > base ? 101 : 0;
  return Number((spent * 100n) / base);
}

async function computeStatus(tx: Tx, ctx: Context, b: BudgetRow, h: HouseholdInfo, requested: string | undefined, forceRebuild: boolean) {
  const spec = specOf(b, h);
  const target = periodContaining(spec, requested ?? todayInTz(h.timezone));

  const cats = await tx
    .select({ bc: budgetCategory, name: category.name })
    .from(budgetCategory)
    .innerJoin(category, eq(category.id, budgetCategory.categoryId))
    .where(and(eq(budgetCategory.householdId, ctx.householdId), eq(budgetCategory.budgetId, b.id), isNull(budgetCategory.deletedAt)))
    .orderBy(asc(category.sortOrder), asc(category.name));
  const bcIds = cats.map((c) => c.bc.id);
  const activeBc = new Set(bcIds);

  const allocs = bcIds.length
    ? await tx
        .select()
        .from(budgetAllocation)
        .where(and(eq(budgetAllocation.householdId, ctx.householdId), inArray(budgetAllocation.budgetCategoryId, bcIds)))
    : [];
  const mvs = await tx
    .select()
    .from(budgetMove)
    .where(and(eq(budgetMove.householdId, ctx.householdId), eq(budgetMove.budgetId, b.id), isNull(budgetMove.reversedAt)));
  const liveMoves = mvs.filter((m) => (m.fromBudgetCategoryId && activeBc.has(m.fromBudgetCategoryId)) || (m.toBudgetCategoryId && activeBc.has(m.toBudgetCategoryId)));

  let first = target.start;
  for (const a of allocs) if (a.periodStart < first) first = a.periodStart;
  for (const m of liveMoves) if (m.periodStart < first) first = m.periodStart;
  const periods = periodsThrough(spec, first, target.start);
  const targetIdx = periods.length - 1;

  // Lines: cache or compute.
  let lines: Record<string, CategoryLine> | null = null;
  if (!forceRebuild && bcIds.length) {
    const snaps = await tx
      .select()
      .from(budgetPeriodSnapshot)
      .where(
        and(
          eq(budgetPeriodSnapshot.householdId, ctx.householdId),
          inArray(budgetPeriodSnapshot.budgetCategoryId, bcIds),
          gte(budgetPeriodSnapshot.periodStart, periods[0]!.start),
          lte(budgetPeriodSnapshot.periodStart, target.start),
        ),
      );
    if (snaps.length === bcIds.length * periods.length && snaps.every((s) => !s.stale)) {
      lines = {};
      for (const s of snaps) {
        if (s.periodStart !== target.start) continue;
        lines[s.budgetCategoryId] = { allocated: s.allocated, carriedIn: s.carriedIn, movesIn: s.movesIn, movesOut: s.movesOut, spent: s.spent, available: s.available };
      }
    }
  }
  if (!lines) {
    const spend = await fetchSpend(
      tx,
      ctx.householdId,
      b.currency,
      cats.map((c) => c.bc.categoryId),
      periods[0]!.start,
      target.end,
    );
    const bcByCat = new Map(cats.map((c) => [c.bc.categoryId, c.bc.id]));
    const results = computeBudget({
      periods,
      categories: cats.map((c) => ({ id: c.bc.id, rolloverMode: c.bc.rolloverMode })),
      allocations: allocs.flatMap((a) => {
        const periodIndex = periodIndexOf(periods, a.periodStart);
        return periodIndex < 0 ? [] : [{ categoryId: a.budgetCategoryId, periodIndex, amount: a.amount }];
      }),
      moves: liveMoves.flatMap((m) => {
        const periodIndex = periodIndexOf(periods, m.periodStart);
        if (periodIndex < 0) return [];
        const from = m.fromBudgetCategoryId && activeBc.has(m.fromBudgetCategoryId) ? m.fromBudgetCategoryId : undefined;
        const to = m.toBudgetCategoryId && activeBc.has(m.toBudgetCategoryId) ? m.toBudgetCategoryId : undefined;
        return [{ from, to, periodIndex, amount: m.amount }];
      }),
      spent: spend.flatMap((s) => {
        const periodIndex = periodIndexOf(periods, s.date);
        const id = bcByCat.get(s.categoryId);
        return periodIndex < 0 || !id ? [] : [{ categoryId: id, periodIndex, amount: s.amount }];
      }),
    });
    lines = results[targetIdx]!.categories;
    if (bcIds.length) {
      await deleteSnapshots(tx, ctx.householdId, b.id, periods[0]!.start);
      const vals = results.flatMap((r) =>
        Object.entries(r.categories).map(([budgetCategoryId, l]) => ({
          householdId: ctx.householdId,
          budgetCategoryId,
          periodStart: r.start,
          ...l,
          stale: false,
        })),
      );
      for (let i = 0; i < vals.length; i += 500) {
        await tx
          .insert(budgetPeriodSnapshot)
          .values(vals.slice(i, i + 500))
          .onConflictDoUpdate({
            target: [budgetPeriodSnapshot.budgetCategoryId, budgetPeriodSnapshot.periodStart],
            set: {
              allocated: sql`excluded.allocated`,
              carriedIn: sql`excluded.carried_in`,
              movesIn: sql`excluded.moves_in`,
              movesOut: sql`excluded.moves_out`,
              spent: sql`excluded.spent`,
              available: sql`excluded.available`,
              stale: false,
              computedAt: sql`now()`,
            },
          });
      }
    }
  }

  const out: CategoryStatus[] = cats.map(({ bc, name }) => {
    const l = lines![bc.id] ?? ZERO_LINE();
    let sinking: SinkingInfo | null = null;
    if (bc.isSinking && bc.sinkingTargetAmount != null && bc.sinkingTargetDate) {
      const periodsRemaining = countPeriodsUntil(spec, target.start, bc.sinkingTargetDate);
      sinking = {
        target: bc.sinkingTargetAmount,
        targetDate: bc.sinkingTargetDate,
        saved: l.carriedIn,
        periodsRemaining,
        suggested: sinkingFundSuggestion({ target: bc.sinkingTargetAmount, saved: l.carriedIn, periodsRemaining }),
      };
    }
    return {
      ...l,
      categoryId: bc.categoryId,
      budgetCategoryId: bc.id,
      name,
      rolloverMode: bc.rolloverMode,
      pct: pctOf(l.spent, l.allocated + l.carriedIn + l.movesIn - l.movesOut),
      sinking,
      autoAllocate: bc.autoAllocate,
    };
  });

  const overall = out.reduce(
    (acc, c) => ({
      allocated: acc.allocated + c.allocated,
      carriedIn: acc.carriedIn + c.carriedIn,
      movesIn: acc.movesIn + c.movesIn,
      movesOut: acc.movesOut + c.movesOut,
      spent: acc.spent + c.spent,
      available: acc.available + c.available,
    }),
    ZERO_LINE(),
  );

  let unassignedAmount: bigint | null = null;
  let income: bigint | null = null;
  if (b.method === "envelope") {
    income = await fetchIncome(tx, ctx.householdId, b.currency, target.start, target.end);
    const periodAllocs = allocs.filter((a) => a.periodStart === target.start);
    const periodMoves = liveMoves
      .filter((m) => m.periodStart === target.start)
      .map((m) => ({
        from: m.fromBudgetCategoryId && activeBc.has(m.fromBudgetCategoryId) ? m.fromBudgetCategoryId : undefined,
        to: m.toBudgetCategoryId && activeBc.has(m.toBudgetCategoryId) ? m.toBudgetCategoryId : undefined,
        amount: m.amount,
      }));
    unassignedAmount = unassigned(income, periodAllocs, periodMoves);
  }

  return {
    budget: b,
    periods: periods.map((p, index) => ({ index, start: p.start, end: p.end, current: index === targetIdx })),
    period: { start: target.start, end: target.end },
    categories: out,
    overall: { ...overall, pct: pctOf(overall.spent, overall.allocated + overall.carriedIn + overall.movesIn - overall.movesOut) },
    income,
    unassigned: unassignedAmount,
  };
}

export type BudgetStatus = Awaited<ReturnType<typeof computeStatus>>;

export const getBudgetStatus = defineService({
  name: "budget.status",
  action: "budget.read",
  write: false,
  input: z.object({ budgetId: z.uuid(), periodStart: dateStr.optional() }),
  async handler(ctx, input, tx) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    return computeStatus(tx, ctx, b, h, input.periodStart, false);
  },
});

/** Admin action: drop every snapshot and rebuild through the period containing `periodStart` (default today). */
export const recalculateBudget = defineService({
  name: "budget.recalculate",
  action: "budget.recalculate",
  write: true,
  input: z.object({ budgetId: z.uuid(), periodStart: dateStr.optional() }),
  async handler(ctx, input, tx, { record }) {
    if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError("Only owners and admins can recalculate budgets");
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    await deleteSnapshots(tx, ctx.householdId, b.id, null);
    const status = await computeStatus(tx, ctx, b, h, input.periodStart, true);
    await record("budget", b.id, "update", null, { recalculated: true, periods: status.periods.length });
    return status;
  },
});

// ---------------------------------------------------------------------------
// suggestions
// ---------------------------------------------------------------------------

export const suggestAllocations = defineService({
  name: "budget.suggest",
  action: "budget.read",
  write: false,
  input: z.object({ budgetId: z.uuid(), months: z.union([z.literal(3), z.literal(6), z.literal(12)]), asOf: dateStr.optional() }),
  async handler(ctx, input, tx) {
    const b = await loadBudget(tx, ctx, input.budgetId);
    const h = await loadHousehold(tx, ctx.householdId);
    const cur = periodContaining(specOf(b, h), input.asOf ?? todayInTz(h.timezone));
    const to = addDays(cur.start, -1);
    const from = addMonths(cur.start, -input.months);
    const cats = await tx
      .select({ bc: budgetCategory, name: category.name })
      .from(budgetCategory)
      .innerJoin(category, eq(category.id, budgetCategory.categoryId))
      .where(and(eq(budgetCategory.householdId, ctx.householdId), eq(budgetCategory.budgetId, b.id), isNull(budgetCategory.deletedAt)))
      .orderBy(asc(category.name));
    const spend = await fetchSpend(tx, ctx.householdId, b.currency, cats.map((c) => c.bc.categoryId), from, to);
    const totals = new Map<string, bigint>();
    for (const s of spend) totals.set(s.categoryId, (totals.get(s.categoryId) ?? 0n) + s.amount);
    return cats.map(({ bc, name }) => {
      const total = totals.get(bc.categoryId) ?? 0n;
      const avg = total > 0n ? divHalfEven(total, BigInt(input.months)) : 0n;
      return { categoryId: bc.categoryId, budgetCategoryId: bc.id, name, months: input.months, total, suggested: avg, window: { from, to } };
    });
  },
});
