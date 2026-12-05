import { and, asc, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { changeRecord } from "@/db/schema/audit";
import { budget, budgetAllocation, budgetCategory } from "@/db/schema/budgets";
import { category, payee } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { allocationRule, ALLOCATION_MODES, ALLOCATION_TARGET_KINDS, incomeSource } from "@/db/schema/income";
import { goal, goalContribution } from "@/db/schema/planning";
import { FREQUENCIES } from "@/db/schema/recurring";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import { diffDays, parseDate, weekday, type DateStr } from "@/lib/engine/cal";
import { periodContaining, type PeriodSpec } from "@/lib/engine/periods";
import {
  assignIncomeSource,
  computeAllocation,
  divHalfEven,
  expectedOccurrences,
  MAX_PERIOD_DAYS,
  percentToScaled,
  trailingWindow,
} from "@/lib/rules/income";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { invalidateBudgetSnapshots } from "./budgets";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD");
const currencyCode = z.string().trim().length(3).transform((s) => s.toUpperCase());
const minorStr = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v));
const nonNegativeMinor = minorStr.refine((v) => v >= 0n, "Amount cannot be negative");
const positiveMinorString = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v))
  .refine((v) => v > 0n, "Amount must be positive")
  .transform((v) => v.toString());

type SourceRow = typeof incomeSource.$inferSelect;
type RuleRow = typeof allocationRule.$inferSelect;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

async function assertOwnAccount(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.id, id), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!row) throw new NotFoundError("Account not found");
}

async function loadSource(tx: Tx, ctx: Context, id: string): Promise<SourceRow> {
  const [row] = await tx
    .select()
    .from(incomeSource)
    .where(and(eq(incomeSource.id, id), eq(incomeSource.householdId, ctx.householdId), isNull(incomeSource.deletedAt)));
  if (!row) throw new NotFoundError("Income source not found");
  return row;
}

async function loadRule(tx: Tx, ctx: Context, id: string): Promise<RuleRow> {
  const [row] = await tx
    .select()
    .from(allocationRule)
    .where(and(eq(allocationRule.id, id), eq(allocationRule.householdId, ctx.householdId), isNull(allocationRule.deletedAt)));
  if (!row) throw new NotFoundError("Allocation rule not found");
  return row;
}

const dateOf = (d: Date): DateStr => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* income_source CRUD                                                  */
/* ------------------------------------------------------------------ */

const sourceFields = {
  name: z.string().trim().min(1).max(120),
  expectedAmount: nonNegativeMinor.nullable().optional(),
  currency: currencyCode,
  accountId: z.uuid().nullable().optional(),
  frequency: z.enum(FREQUENCIES),
  intervalCount: z.number().int().min(1).max(366),
  dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  isVariable: z.boolean(),
  recurringTemplateId: z.uuid().nullable().optional(),
  active: z.boolean(),
};

export const createIncomeSource = defineService({
  name: "income.createSource",
  action: "income.create",
  write: true,
  input: z.object({
    ...sourceFields,
    frequency: sourceFields.frequency.default("monthly"),
    intervalCount: sourceFields.intervalCount.default(1),
    isVariable: sourceFields.isVariable.default(false),
    active: sourceFields.active.default(true),
  }),
  async handler(ctx, input, tx, { record }) {
    if (input.accountId) await assertOwnAccount(tx, ctx, input.accountId);
    const { recurringTemplateId, ...rest } = input;
    const [row] = await tx
      .insert(incomeSource)
      .values({ ...rest, recurringTemplateId: recurringTemplateId ?? null, householdId: ctx.householdId })
      .returning();
    await record("income_source", row.id, "create", null, row);
    return row;
  },
});

export const updateIncomeSource = defineService({
  name: "income.updateSource",
  action: "income.update",
  write: true,
  input: z.object({ id: z.uuid() }).extend({
    name: sourceFields.name.optional(),
    expectedAmount: sourceFields.expectedAmount,
    currency: sourceFields.currency.optional(),
    accountId: sourceFields.accountId,
    frequency: sourceFields.frequency.optional(),
    intervalCount: sourceFields.intervalCount.optional(),
    dayOfMonth: sourceFields.dayOfMonth,
    isVariable: sourceFields.isVariable.optional(),
    active: sourceFields.active.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadSource(tx, ctx, input.id);
    if (input.accountId) await assertOwnAccount(tx, ctx, input.accountId);
    const { id, ...fields } = input;
    const set: Partial<typeof incomeSource.$inferInsert> = { updatedAt: new Date() };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) (set as Record<string, unknown>)[k] = v;
    const [after] = await tx
      .update(incomeSource)
      .set(set)
      .where(and(eq(incomeSource.id, id), eq(incomeSource.householdId, ctx.householdId)))
      .returning();
    await record("income_source", id, "update", before, after);
    return after!;
  },
});

export const deleteIncomeSource = defineService({
  name: "income.deleteSource",
  action: "income.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadSource(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(incomeSource)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(incomeSource.id, input.id), eq(incomeSource.householdId, ctx.householdId)))
      .returning();
    await record("income_source", input.id, "delete", before, after);
    return after!;
  },
});

export const listIncomeSources = defineService({
  name: "income.listSources",
  action: "income.read",
  write: false,
  input: z.object({ includeInactive: z.boolean().default(false) }).default({ includeInactive: false }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(incomeSource)
      .where(
        and(
          eq(incomeSource.householdId, ctx.householdId),
          isNull(incomeSource.deletedAt),
          input.includeInactive ? undefined : eq(incomeSource.active, true),
        ),
      )
      .orderBy(asc(incomeSource.name), asc(incomeSource.id));
  },
});

/* ------------------------------------------------------------------ */
/* expected vs actual                                                  */
/* ------------------------------------------------------------------ */

type IncomeTx = {
  id: string;
  date: string;
  amount: bigint;
  amountBase: bigint;
  currency: string;
  accountId: string;
  payee: string | null;
  rawPayee: string | null;
};

async function fetchIncomeTx(tx: Tx, ctx: Context, from: string, to: string): Promise<IncomeTx[]> {
  return tx
    .select({
      id: transaction.id,
      date: transaction.date,
      amount: transaction.amount,
      amountBase: transaction.amountBase,
      currency: transaction.currency,
      accountId: transaction.accountId,
      payee: payee.name,
      rawPayee: transaction.rawPayee,
    })
    .from(transaction)
    .leftJoin(payee, eq(payee.id, transaction.payeeId))
    .where(
      and(
        eq(transaction.householdId, ctx.householdId),
        isNull(transaction.deletedAt),
        eq(transaction.type, "income"),
        inArray(transaction.status, ["pending", "cleared"]),
        gte(transaction.date, from),
        lte(transaction.date, to),
      ),
    );
}

const inSourceCurrency = (t: IncomeTx, currency: string) => (t.currency === currency ? t.amount : t.amountBase);

/**
 * Per source: scheduled amount for the period, income received (transactions matched by payee name,
 * else by the source account), variance, and for variable sources the trailing monthly average.
 */
export const expectedVsActual = defineService({
  name: "income.expectedVsActual",
  action: "income.read",
  write: false,
  input: z.object({
    period: z.object({ from: dateStr, to: dateStr }),
    trailingMonths: z.number().int().min(1).max(36).default(6),
    sourceId: z.uuid().optional(),
  }),
  async handler(ctx, input, tx) {
    const { from, to } = input.period;
    if (to < from) throw new ValidationError("Period end is before its start");
    if (diffDays(to, from) > MAX_PERIOD_DAYS) throw new ValidationError("Period is too long");

    const sources = await tx
      .select()
      .from(incomeSource)
      .where(and(eq(incomeSource.householdId, ctx.householdId), isNull(incomeSource.deletedAt), eq(incomeSource.active, true)))
      .orderBy(asc(incomeSource.name), asc(incomeSource.id));
    if (input.sourceId && !sources.some((s) => s.id === input.sourceId)) throw new NotFoundError("Income source not found");

    const win = trailingWindow(from, input.trailingMonths);
    const fetchFrom = win.start < from ? win.start : from;
    const txs = await fetchIncomeTx(tx, ctx, fetchFrom, to);

    const matched = new Map<string, IncomeTx[]>(sources.map((s) => [s.id, []]));
    let unmatched = 0n;
    for (const t of txs) {
      const s = assignIncomeSource(sources, t);
      if (s) matched.get(s.id)!.push(t);
      else if (t.date >= from && t.date <= to) unmatched += t.amountBase;
    }

    const rows = sources
      .filter((s) => !input.sourceId || s.id === input.sourceId)
      .map((s) => {
        const mine = matched.get(s.id)!;
        const inPeriod = mine.filter((t) => t.date >= from && t.date <= to);
        const received = inPeriod.reduce((a, t) => a + inSourceCurrency(t, s.currency), 0n);
        const occurrences = expectedOccurrences(
          {
            frequency: s.frequency,
            intervalCount: s.intervalCount,
            dayOfMonth: s.dayOfMonth,
            anchor: dateOf(s.createdAt),
          },
          from,
          to,
        );
        const expected = (s.expectedAmount ?? 0n) * BigInt(occurrences);
        let trailingAverage: bigint | null = null;
        if (s.isVariable) {
          const total = mine
            .filter((t) => t.date >= win.start && t.date <= win.end)
            .reduce((a, t) => a + inSourceCurrency(t, s.currency), 0n);
          trailingAverage = divHalfEven(total, BigInt(input.trailingMonths));
        }
        return {
          sourceId: s.id,
          name: s.name,
          currency: s.currency,
          isVariable: s.isVariable,
          occurrences,
          expected,
          received,
          variance: received - expected,
          transactionCount: inPeriod.length,
          trailingAverage,
        };
      });
    return { period: input.period, sources: rows, unmatchedBase: unmatched };
  },
});

/* ------------------------------------------------------------------ */
/* allocation_rule CRUD                                                */
/* ------------------------------------------------------------------ */

const targetSchema = z
  .object({
    kind: z.enum(ALLOCATION_TARGET_KINDS),
    targetId: z.uuid(),
    fixedAmount: positiveMinorString.optional(),
    percent: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,4})?$/, "Percent must be a decimal with up to 4 places")
      .optional(),
  })
  .refine((t) => (t.fixedAmount === undefined) !== (t.percent === undefined), "Give exactly one of fixedAmount or percent")
  .refine((t) => t.percent === undefined || (percentToScaled(t.percent) ?? 0n) > 0n, "Percent must be greater than 0");

export type AllocationTarget = z.output<typeof targetSchema>;

const targetsSchema = z
  .array(targetSchema)
  .min(1)
  .max(30)
  .refine(
    (ts) => ts.reduce((a, t) => a + (t.percent !== undefined ? (percentToScaled(t.percent) ?? 0n) : 0n), 0n) <= 1_000_000n,
    "Percentages add up to more than 100",
  );

async function assertTargetsOwned(tx: Tx, ctx: Context, targets: AllocationTarget[]) {
  for (const kind of ALLOCATION_TARGET_KINDS) {
    const ids = [...new Set(targets.filter((t) => t.kind === kind).map((t) => t.targetId))];
    if (ids.length === 0) continue;
    let n = 0;
    if (kind === "budget_category") {
      const rows = await tx
        .select({ id: budgetCategory.id })
        .from(budgetCategory)
        .where(and(eq(budgetCategory.householdId, ctx.householdId), isNull(budgetCategory.deletedAt), inArray(budgetCategory.id, ids)));
      n = rows.length;
    } else if (kind === "goal") {
      const rows = await tx
        .select({ id: goal.id })
        .from(goal)
        .where(and(eq(goal.householdId, ctx.householdId), isNull(goal.deletedAt), inArray(goal.id, ids)));
      n = rows.length;
    } else {
      const rows = await tx
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt), inArray(account.id, ids)));
      n = rows.length;
    }
    if (n !== ids.length) throw new NotFoundError("Allocation target not found");
  }
}

export const createAllocationRule = defineService({
  name: "income.createAllocationRule",
  action: "income.create",
  write: true,
  input: z.object({
    incomeSourceId: z.uuid(),
    name: z.string().trim().min(1).max(120),
    mode: z.enum(ALLOCATION_MODES).default("confirm"),
    enabled: z.boolean().default(true),
    targets: targetsSchema,
  }),
  async handler(ctx, input, tx, { record }) {
    await loadSource(tx, ctx, input.incomeSourceId);
    await assertTargetsOwned(tx, ctx, input.targets);
    const [row] = await tx
      .insert(allocationRule)
      .values({ householdId: ctx.householdId, ...input })
      .returning();
    await record("allocation_rule", row.id, "create", null, row);
    return row;
  },
});

export const updateAllocationRule = defineService({
  name: "income.updateAllocationRule",
  action: "income.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(120).optional(),
    mode: z.enum(ALLOCATION_MODES).optional(),
    enabled: z.boolean().optional(),
    targets: targetsSchema.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadRule(tx, ctx, input.id);
    if (input.targets) await assertTargetsOwned(tx, ctx, input.targets);
    const { id, ...fields } = input;
    const set: Partial<typeof allocationRule.$inferInsert> = { updatedAt: new Date() };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) (set as Record<string, unknown>)[k] = v;
    const [after] = await tx
      .update(allocationRule)
      .set(set)
      .where(and(eq(allocationRule.id, id), eq(allocationRule.householdId, ctx.householdId)))
      .returning();
    await record("allocation_rule", id, "update", before, after);
    return after!;
  },
});

export const deleteAllocationRule = defineService({
  name: "income.deleteAllocationRule",
  action: "income.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadRule(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(allocationRule)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(allocationRule.id, input.id), eq(allocationRule.householdId, ctx.householdId)))
      .returning();
    await record("allocation_rule", input.id, "delete", before, after);
    return after!;
  },
});

export const listAllocationRules = defineService({
  name: "income.listAllocationRules",
  action: "income.read",
  write: false,
  input: z.object({ incomeSourceId: z.uuid().optional() }).default({}),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(allocationRule)
      .where(
        and(
          eq(allocationRule.householdId, ctx.householdId),
          isNull(allocationRule.deletedAt),
          input.incomeSourceId ? eq(allocationRule.incomeSourceId, input.incomeSourceId) : undefined,
        ),
      )
      .orderBy(asc(allocationRule.createdAt), asc(allocationRule.id));
  },
});

/* ------------------------------------------------------------------ */
/* allocation preview / apply / reverse                                */
/* ------------------------------------------------------------------ */

type ResolvedTarget = {
  kind: AllocationTarget["kind"];
  targetId: string;
  label: string;
  currency: string | null;
  /** For budget_category: the parent budget row. */
  budget?: typeof budget.$inferSelect;
  missing: boolean;
};

async function resolveTarget(tx: Tx, ctx: Context, t: AllocationTarget): Promise<ResolvedTarget> {
  if (t.kind === "budget_category") {
    const [r] = await tx
      .select({ b: budget, name: category.name })
      .from(budgetCategory)
      .innerJoin(budget, eq(budget.id, budgetCategory.budgetId))
      .innerJoin(category, eq(category.id, budgetCategory.categoryId))
      .where(
        and(
          eq(budgetCategory.id, t.targetId),
          eq(budgetCategory.householdId, ctx.householdId),
          isNull(budgetCategory.deletedAt),
          eq(budget.householdId, ctx.householdId),
          isNull(budget.deletedAt),
        ),
      );
    return r
      ? { kind: t.kind, targetId: t.targetId, label: r.name, currency: r.b.currency, budget: r.b, missing: false }
      : { kind: t.kind, targetId: t.targetId, label: "Missing envelope", currency: null, missing: true };
  }
  if (t.kind === "goal") {
    const [r] = await tx
      .select()
      .from(goal)
      .where(and(eq(goal.id, t.targetId), eq(goal.householdId, ctx.householdId), isNull(goal.deletedAt)));
    return r
      ? { kind: t.kind, targetId: t.targetId, label: r.name, currency: r.currency, missing: false }
      : { kind: t.kind, targetId: t.targetId, label: "Missing goal", currency: null, missing: true };
  }
  const [r] = await tx
    .select()
    .from(account)
    .where(and(eq(account.id, t.targetId), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  return r
    ? { kind: t.kind, targetId: t.targetId, label: r.name, currency: r.currency, missing: false }
    : { kind: t.kind, targetId: t.targetId, label: "Missing account", currency: null, missing: true };
}

async function loadIncomeTx(tx: Tx, ctx: Context, id: string) {
  const [t] = await tx
    .select({ t: transaction, payeeName: payee.name })
    .from(transaction)
    .leftJoin(payee, eq(payee.id, transaction.payeeId))
    .where(and(eq(transaction.id, id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
  if (!t) throw new NotFoundError("Transaction not found");
  if (t.t.type !== "income" || t.t.amount <= 0n) throw new ValidationError("Only income transactions can be allocated");
  return t;
}

type Plan = {
  transactionId: string;
  ruleId: string;
  ruleName: string;
  currency: string;
  total: bigint;
  items: {
    kind: AllocationTarget["kind"];
    targetId: string;
    label: string;
    mode: "fixed" | "percent";
    requested: string;
    amount: bigint;
    capped: boolean;
    /** Why this target gets nothing, if so. */
    skipped: string | null;
  }[];
  unassigned: bigint;
};

async function buildPlan(
  tx: Tx,
  ctx: Context,
  transactionId: string,
  ruleId?: string,
): Promise<{ plan: Plan; resolved: ResolvedTarget[]; txRow: typeof transaction.$inferSelect }> {
  const { t, payeeName } = await loadIncomeTx(tx, ctx, transactionId);

  let rule: RuleRow | undefined;
  if (ruleId) {
    rule = await loadRule(tx, ctx, ruleId);
  } else {
    const sources = await tx
      .select()
      .from(incomeSource)
      .where(and(eq(incomeSource.householdId, ctx.householdId), isNull(incomeSource.deletedAt), eq(incomeSource.active, true)))
      .orderBy(asc(incomeSource.name), asc(incomeSource.id));
    const s = assignIncomeSource(sources, { payee: payeeName, rawPayee: t.rawPayee, accountId: t.accountId });
    if (s) {
      [rule] = await tx
        .select()
        .from(allocationRule)
        .where(
          and(
            eq(allocationRule.householdId, ctx.householdId),
            eq(allocationRule.incomeSourceId, s.id),
            eq(allocationRule.enabled, true),
            isNull(allocationRule.deletedAt),
          ),
        )
        .orderBy(asc(allocationRule.createdAt), asc(allocationRule.id))
        .limit(1);
    }
  }
  if (!rule) throw new NotFoundError("No allocation rule applies to this transaction");

  const targets = z.array(targetSchema).parse(rule.targets);
  const resolved: ResolvedTarget[] = [];
  for (const target of targets) resolved.push(await resolveTarget(tx, ctx, target));

  const skipReason = (r: ResolvedTarget): string | null => {
    if (r.missing) return "Target no longer exists";
    if (r.currency !== t.currency) return `Currency mismatch (${r.currency} vs ${t.currency})`;
    if (r.kind === "account" && r.targetId === t.accountId) return "Same account as the income";
    return null;
  };
  const reasons = targets.map((target, i) => skipReason(resolved[i]));
  const calc = computeAllocation(
    t.amount,
    targets.map((target, i) => ({ fixedAmount: target.fixedAmount, percent: target.percent, skip: reasons[i] !== null })),
  );

  return {
    txRow: t,
    resolved,
    plan: {
      transactionId,
      ruleId: rule.id,
      ruleName: rule.name,
      currency: t.currency,
      total: t.amount,
      items: targets.map((target, i) => ({
        kind: target.kind,
        targetId: target.targetId,
        label: resolved[i].label,
        mode: target.fixedAmount !== undefined ? "fixed" : "percent",
        requested: target.fixedAmount ?? `${target.percent}%`,
        amount: calc.amounts[i],
        capped: calc.capped[i],
        skipped: reasons[i],
      })),
      unassigned: calc.unassigned,
    },
  };
}

/** What would happen: fixed amounts first, then percent of the remainder, rest Unassigned. Writes nothing. */
export const previewAllocation = defineService({
  name: "income.previewAllocation",
  action: "income.read",
  write: false,
  input: z.object({ transactionId: z.uuid(), ruleId: z.uuid().optional() }),
  async handler(ctx, input, tx) {
    return (await buildPlan(tx, ctx, input.transactionId, input.ruleId)).plan;
  },
});

const ENTITY = "income_allocation";

type Created = { entity: "budget_allocation" | "goal_contribution" | "transaction"; id: string; op: "create" | "update"; beforeAmount?: string };
type AppliedItem = { kind: string; targetId: string; amount: string; created: Created[] };
type AppliedState = { ruleId: string; items: AppliedItem[]; unassigned: string };

async function latestApplied(tx: Tx, ctx: Context, transactionId: string) {
  const [r] = await tx
    .select()
    .from(changeRecord)
    .where(and(eq(changeRecord.householdId, ctx.householdId), eq(changeRecord.entity, ENTITY), eq(changeRecord.entityId, transactionId)))
    .orderBy(desc(changeRecord.createdAt), desc(changeRecord.id))
    .limit(1);
  return r && r.op === "create" ? r : null;
}

function specOf(b: typeof budget.$inferSelect, firstDayOfWeek: number): PeriodSpec {
  switch (b.periodType) {
    case "monthly":
      return { type: "monthly" };
    case "custom_day":
      return { type: "custom_day", day: b.periodAnchorDay ?? (b.periodAnchor ? parseDate(b.periodAnchor).d : 1) };
    case "weekly":
      return { type: "weekly", firstDayOfWeek: b.periodAnchor ? weekday(b.periodAnchor) : firstDayOfWeek };
    case "biweekly":
      if (!b.periodAnchor) throw new ValidationError("Biweekly budget needs an anchor date");
      return { type: "biweekly", anchor: b.periodAnchor };
    case "custom_range":
      if (!b.periodAnchor || !b.rangeEnd) throw new ValidationError("Custom range budget needs a start and end date");
      return { type: "custom_range", start: b.periodAnchor, end: b.rangeEnd };
  }
}

/**
 * Apply the allocation in one service call (one change_set): budget_allocation rows (added onto any
 * existing amount for the period), goal contributions, and transfers to other accounts.
 * Returns the change set id so the whole thing can be reversed with reverseAllocation.
 */
export const applyAllocation = defineService({
  name: "income.applyAllocation",
  action: "income.apply",
  write: true,
  input: z.object({ transactionId: z.uuid(), ruleId: z.uuid().optional() }),
  async handler(ctx, input, tx, { record }) {
    if (await latestApplied(tx, ctx, input.transactionId)) throw new ConflictError("This income is already allocated");
    const { plan, resolved, txRow } = await buildPlan(tx, ctx, input.transactionId, input.ruleId);
    const [h] = await tx.select({ dow: household.firstDayOfWeek }).from(household).where(eq(household.id, ctx.householdId));
    const dow = h?.dow ?? 1;

    const applied: AppliedItem[] = [];
    for (const [i, item] of plan.items.entries()) {
      const r = resolved[i];
      const out: AppliedItem = { kind: item.kind, targetId: item.targetId, amount: item.amount.toString(), created: [] };
      applied.push(out);
      if (item.amount <= 0n || item.skipped) continue;

      if (item.kind === "budget_category") {
        const periodStart = periodContaining(specOf(r.budget!, dow), txRow.date).start;
        const [existing] = await tx
          .select()
          .from(budgetAllocation)
          .where(
            and(
              eq(budgetAllocation.householdId, ctx.householdId),
              eq(budgetAllocation.budgetCategoryId, item.targetId),
              eq(budgetAllocation.periodStart, periodStart),
            ),
          );
        if (existing) {
          const [row] = await tx
            .update(budgetAllocation)
            .set({ amount: existing.amount + item.amount, updatedAt: new Date() })
            .where(and(eq(budgetAllocation.id, existing.id), eq(budgetAllocation.householdId, ctx.householdId)))
            .returning();
          await record("budget_allocation", existing.id, "update", existing, row);
          out.created.push({ entity: "budget_allocation", id: existing.id, op: "update", beforeAmount: existing.amount.toString() });
        } else {
          const [row] = await tx
            .insert(budgetAllocation)
            .values({ householdId: ctx.householdId, budgetCategoryId: item.targetId, periodStart, amount: item.amount })
            .returning();
          await record("budget_allocation", row.id, "create", null, row);
          out.created.push({ entity: "budget_allocation", id: row.id, op: "create" });
        }
        await invalidateBudgetSnapshots(tx, ctx.householdId, periodStart);
      } else if (item.kind === "goal") {
        const [row] = await tx
          .insert(goalContribution)
          .values({
            householdId: ctx.householdId,
            goalId: item.targetId,
            date: txRow.date,
            amount: item.amount,
            transactionId: txRow.id,
            note: `Allocation: ${plan.ruleName}`,
          })
          .returning();
        await record("goal_contribution", row.id, "create", null, row);
        out.created.push({ entity: "goal_contribution", id: row.id, op: "create" });
      } else {
        const transferId = crypto.randomUUID();
        const baseAmt = txRow.amount === 0n ? 0n : divHalfEven(item.amount * txRow.amountBase, txRow.amount);
        const legs: { accountId: string; amount: bigint; base: bigint }[] = [
          { accountId: txRow.accountId, amount: -item.amount, base: -baseAmt },
          { accountId: item.targetId, amount: item.amount, base: baseAmt },
        ];
        for (const leg of legs) {
          const [row] = await tx
            .insert(transaction)
            .values({
              householdId: ctx.householdId,
              accountId: leg.accountId,
              date: txRow.date,
              amount: leg.amount,
              currency: txRow.currency,
              amountBase: leg.base,
              fxRate: txRow.fxRate,
              fxRateDate: txRow.fxRateDate,
              fxRateSource: txRow.fxRateSource,
              type: "transfer",
              status: "cleared",
              notes: `Allocation: ${plan.ruleName}`,
              transferId,
            })
            .returning();
          const [split] = await tx
            .insert(transactionSplit)
            .values({
              householdId: ctx.householdId,
              transactionId: row.id,
              categoryId: null,
              amount: leg.amount,
              amountBase: leg.base,
            })
            .returning();
          await record("transaction", row.id, "create", null, { ...row, splits: [split] });
          out.created.push({ entity: "transaction", id: row.id, op: "create" });
        }
        await invalidateBudgetSnapshots(tx, ctx.householdId, txRow.date);
      }
    }

    const state: AppliedState = { ruleId: plan.ruleId, items: applied, unassigned: plan.unassigned.toString() };
    await record(ENTITY, txRow.id, "create", null, state);
    const [marker] = await tx
      .select({ changeSetId: changeRecord.changeSetId })
      .from(changeRecord)
      .where(and(eq(changeRecord.householdId, ctx.householdId), eq(changeRecord.entity, ENTITY), eq(changeRecord.entityId, txRow.id)))
      .orderBy(desc(changeRecord.createdAt), desc(changeRecord.id))
      .limit(1);
    return { changeSetId: marker!.changeSetId, plan, applied };
  },
});

/** Undo applyAllocation: removes created rows, restores bumped envelope amounts, soft-deletes transfers. */
export const reverseAllocation = defineService({
  name: "income.reverseAllocation",
  action: "income.apply",
  write: true,
  input: z.object({ transactionId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const marker = await latestApplied(tx, ctx, input.transactionId);
    if (!marker) throw new NotFoundError("No allocation to reverse");
    const state = marker.after as AppliedState;
    const now = new Date();
    let earliest: string | null = null;
    const note = (d: string) => {
      if (!earliest || d < earliest) earliest = d;
    };

    for (const item of [...state.items].reverse()) {
      for (const c of [...item.created].reverse()) {
        if (c.entity === "budget_allocation") {
          const [row] = await tx
            .select()
            .from(budgetAllocation)
            .where(and(eq(budgetAllocation.id, c.id), eq(budgetAllocation.householdId, ctx.householdId)));
          if (!row) continue;
          note(row.periodStart);
          if (c.op === "create") {
            await tx.delete(budgetAllocation).where(and(eq(budgetAllocation.id, c.id), eq(budgetAllocation.householdId, ctx.householdId)));
            await record("budget_allocation", c.id, "delete", row, null);
          } else {
            const [after] = await tx
              .update(budgetAllocation)
              .set({ amount: BigInt(c.beforeAmount!), updatedAt: now })
              .where(and(eq(budgetAllocation.id, c.id), eq(budgetAllocation.householdId, ctx.householdId)))
              .returning();
            await record("budget_allocation", c.id, "update", row, after);
          }
        } else if (c.entity === "goal_contribution") {
          const [row] = await tx
            .select()
            .from(goalContribution)
            .where(and(eq(goalContribution.id, c.id), eq(goalContribution.householdId, ctx.householdId), isNull(goalContribution.deletedAt)));
          if (!row) continue;
          const [after] = await tx
            .update(goalContribution)
            .set({ deletedAt: now })
            .where(and(eq(goalContribution.id, c.id), eq(goalContribution.householdId, ctx.householdId)))
            .returning();
          await record("goal_contribution", c.id, "delete", row, after);
        } else {
          const [row] = await tx
            .select()
            .from(transaction)
            .where(and(eq(transaction.id, c.id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
          if (!row) continue;
          note(row.date);
          const [after] = await tx
            .update(transaction)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(transaction.id, c.id), eq(transaction.householdId, ctx.householdId)))
            .returning();
          await record("transaction", c.id, "delete", row, after);
        }
      }
    }
    if (earliest) await invalidateBudgetSnapshots(tx, ctx.householdId, earliest);
    await record(ENTITY, input.transactionId, "delete", state, null);
    return { transactionId: input.transactionId, reversed: true as const };
  },
});
