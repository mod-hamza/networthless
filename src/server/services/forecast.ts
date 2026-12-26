import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { currency as currencyTable } from "@/db/schema/money";
import { bill, installmentPayment, installmentPlan, recurringOccurrence, recurringTemplate } from "@/db/schema/recurring";
import { incomeSource } from "@/db/schema/income";
import { todayInTz } from "@/lib/dates";
import {
  addDays,
  addMonths,
  daysInMonth,
  divHalfEven,
  diffDays,
  fmtDate,
  forecast,
  occurrences,
  parseDate,
  type ForecastInput,
  type ForecastResult,
  type RecurrenceRule,
  type ScheduledItem,
} from "@/lib/engine";
import { convert } from "@/lib/money";
import type { Context } from "../context";
import { defineService } from "../service";
import { getAccountBalances } from "./accounts";
import { rateFor } from "./debt-plans";
import { householdInfo } from "./networth";
import { ruleOf } from "./recurring";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const HORIZONS = [3, 6, 12] as const;
export const DEFAULT_WINDOW_MONTHS = 3;
/** Cash-flow accounts used when the caller does not pick any. */
const CASHFLOW_TYPES = ["cash", "bank", "credit_card"] as const;
export const UNCATEGORIZED = "uncategorized";

export const forecastOptions = z.object({
  horizonMonths: z.union([z.literal(3), z.literal(6), z.literal(12)]).default(6),
  accountIds: z.array(z.uuid()).max(100).optional(),
  /** Trailing window for the variable-spend average. */
  windowMonths: z.number().int().min(1).max(24).default(DEFAULT_WINDOW_MONTHS),
  today: ISO_DATE.optional(),
});
export type ForecastOptions = z.input<typeof forecastOptions>;

export type ForecastBundle = {
  today: string;
  endDate: string;
  baseCurrency: string;
  decimals: number;
  accountIds: string[];
  horizonMonths: number;
  input: ForecastInput;
  warnings: string[];
};

function clampDay(y: number, m: number, day: number): string {
  return fmtDate(y, m, Math.min(day, daysInMonth(y, m)));
}

/**
 * Everything the engine needs, in base currency: balances (available), scheduled recurring occurrences,
 * installments, standalone bills and income sources, plus the trailing variable-spend average per category.
 * Spend that came from a recurring item, installment or bill is excluded from the average (it is scheduled).
 */
export async function loadForecastInput(tx: Tx, ctx: Context, raw: ForecastOptions): Promise<ForecastBundle> {
  const opts = forecastOptions.parse(raw);
  const info = await householdInfo(tx, ctx.householdId);
  const today = opts.today ?? todayInTz(info.timezone);
  const endDate = addMonths(today, opts.horizonMonths);
  const horizonDays = diffDays(endDate, today);
  const warnings: string[] = [];

  const acctRows = await tx
    .select({ id: account.id, type: account.type })
    .from(account)
    .where(
      and(
        eq(account.householdId, ctx.householdId),
        isNull(account.deletedAt),
        eq(account.archived, false),
        opts.accountIds ? inArray(account.id, opts.accountIds) : inArray(account.type, [...CASHFLOW_TYPES]),
      ),
    );
  const ids = acctRows.map((a) => a.id);
  const idSet = new Set(ids);

  const { accounts } = await getAccountBalances(ctx, {});
  const startBalances: Record<string, bigint> = {};
  for (const a of accounts) {
    if (!idSet.has(a.id)) continue;
    if (a.baseAvailableMinor === null) {
      warnings.push(`No FX rate for ${a.currency}; ${a.name} left out.`);
      idSet.delete(a.id);
      continue;
    }
    startBalances[a.id] = BigInt(a.baseAvailableMinor);
  }

  const decimals = new Map((await tx.select().from(currencyTable)).map((c) => [c.code, c.decimals]));
  const rates = new Map<string, string | null>();
  const toBase = async (amount: bigint, cur: string): Promise<bigint | null> => {
    if (cur === info.base) return amount;
    if (!rates.has(cur)) {
      try {
        rates.set(cur, await rateFor(tx, cur, info.base, today, ctx.householdId));
      } catch {
        rates.set(cur, null);
        warnings.push(`No FX rate for ${cur}; those items left out.`);
      }
    }
    const rate = rates.get(cur);
    if (!rate) return null;
    return convert(amount, decimals.get(cur) ?? 2, info.baseDecimals, rate);
  };

  const scheduled: ScheduledItem[] = [];
  const push = async (date: string, amount: bigint, cur: string, accountId: string, sourceId?: string) => {
    if (!idSet.has(accountId)) return;
    const v = await toBase(amount, cur);
    if (v === null) return;
    scheduled.push({ date: date < today ? today : date, amount: v, accountId, sourceId });
  };

  // Recurring templates: rule dates in the window, minus posted/skipped occurrences, plus overdue open ones.
  const templates = await tx
    .select()
    .from(recurringTemplate)
    .where(and(eq(recurringTemplate.householdId, ctx.householdId), isNull(recurringTemplate.deletedAt), eq(recurringTemplate.active, true)));
  const occRows = templates.length
    ? await tx
        .select()
        .from(recurringOccurrence)
        .where(
          and(
            eq(recurringOccurrence.householdId, ctx.householdId),
            inArray(recurringOccurrence.templateId, templates.map((t) => t.id)),
            lte(recurringOccurrence.dueDate, endDate),
          ),
        )
        .orderBy(asc(recurringOccurrence.dueDate))
    : [];
  const occByKey = new Map(occRows.map((o) => [`${o.templateId}|${o.dueDate}`, o]));
  for (const t of templates) {
    const legs = async (date: string, amount: bigint) => {
      if (t.type === "transfer") {
        const abs = amount < 0n ? -amount : amount;
        await push(date, -abs, t.currency, t.accountId, t.id);
        if (t.transferToAccountId) await push(date, abs, t.currency, t.transferToAccountId, t.id);
      } else {
        await push(date, amount, t.currency, t.accountId, t.id);
      }
    };
    for (const o of occRows) {
      if (o.templateId !== t.id || o.dueDate >= today) continue;
      if (o.status === "scheduled" || o.status === "pending_confirm") await legs(today, o.amount ?? t.amount);
    }
    for (const date of occurrences(ruleOf(t), today, endDate)) {
      const o = occByKey.get(`${t.id}|${date}`);
      if (o && (o.status === "posted" || o.status === "skipped")) continue;
      await legs(date, o?.amount ?? t.amount);
    }
  }

  // Installments.
  const pays = await tx
    .select({ p: installmentPayment, cur: installmentPlan.currency, acct: installmentPlan.accountId, plan: installmentPlan.id })
    .from(installmentPayment)
    .innerJoin(installmentPlan, eq(installmentPlan.id, installmentPayment.planId))
    .where(
      and(
        eq(installmentPayment.householdId, ctx.householdId),
        eq(installmentPlan.householdId, ctx.householdId),
        isNull(installmentPlan.deletedAt),
        eq(installmentPlan.status, "active"),
        eq(installmentPayment.status, "scheduled"),
        lte(installmentPayment.dueDate, endDate),
      ),
    );
  for (const r of pays) await push(r.p.dueDate, -r.p.amount, r.cur, r.acct, r.plan);

  // Standalone bills (bills from a recurring template are already covered above).
  const bills = await tx
    .select()
    .from(bill)
    .where(
      and(
        eq(bill.householdId, ctx.householdId),
        isNull(bill.deletedAt),
        isNull(bill.templateId),
        inArray(bill.status, ["upcoming", "overdue"]),
        lte(bill.dueDate, endDate),
      ),
    );
  for (const b of bills) {
    if (!b.accountId) continue;
    const abs = b.amount < 0n ? -b.amount : b.amount;
    await push(b.dueDate, -abs, b.currency, b.accountId, b.id);
  }

  // Expected income that has no recurring template of its own.
  const sources = await tx
    .select()
    .from(incomeSource)
    .where(
      and(
        eq(incomeSource.householdId, ctx.householdId),
        isNull(incomeSource.deletedAt),
        eq(incomeSource.active, true),
        isNull(incomeSource.recurringTemplateId),
      ),
    );
  const t0 = parseDate(today);
  for (const s of sources) {
    if (!s.accountId || s.expectedAmount === null) continue;
    const rule: RecurrenceRule = {
      freq: s.frequency,
      interval: s.intervalCount,
      byMonthDay: s.frequency === "monthly" || s.frequency === "yearly" ? (s.dayOfMonth ?? t0.d) : undefined,
      start: s.frequency === "monthly" || s.frequency === "yearly" ? clampDay(t0.y, t0.m, s.dayOfMonth ?? t0.d) : today,
    };
    for (const date of occurrences(rule, today, endDate)) await push(date, s.expectedAmount, s.currency, s.accountId, s.id);
  }

  // Variable spend: trailing average per category, in base currency.
  const windowStart = addMonths(today, -opts.windowMonths);
  const windowDays = Math.max(diffDays(today, windowStart), 1);
  const spendRows = (await tx.execute(sql`
    select t.date::text as date, coalesce(s.category_id::text, ${sql.raw(`'${UNCATEGORIZED}'`)}) as category,
           sum(-coalesce(s.amount_base, round(s.amount * t.fx_rate)::bigint, t.amount_base))::text as spent
    from transaction t
    left join transaction_split s on s.transaction_id = t.id and s.household_id = ${ctx.householdId}
    where t.household_id = ${ctx.householdId} and t.deleted_at is null
      and t.type = 'expense' and t.status in ('pending', 'cleared')
      and t.date >= ${windowStart}::date and t.date < ${today}::date
      and t.recurring_occurrence_id is null and t.transfer_id is null
      and ${ids.length ? sql`t.account_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})` : sql`false`}
      and not exists (select 1 from installment_payment ip where ip.transaction_id = t.id)
      and not exists (select 1 from bill b where b.paid_transaction_id = t.id)
    group by t.date, coalesce(s.category_id::text, ${sql.raw(`'${UNCATEGORIZED}'`)})
  `)) as unknown as { date: string; category: string; spent: string }[];
  const perCategory = new Map<string, bigint>();
  const perDay = new Map<string, bigint>();
  let total = 0n;
  for (const r of spendRows) {
    const v = BigInt(r.spent);
    total += v;
    perCategory.set(r.category, (perCategory.get(r.category) ?? 0n) + v);
    perDay.set(r.date, (perDay.get(r.date) ?? 0n) + v);
  }
  const n = BigInt(windowDays);
  const mean = total > 0n ? divHalfEven(total, n) : 0n;
  let sumSq = 0;
  const meanNum = Number(total) / windowDays;
  for (let i = 0; i < windowDays; i++) {
    const v = Number(perDay.get(addDays(windowStart, i)) ?? 0n);
    sumSq += (v - meanNum) ** 2;
  }
  const std = windowDays > 1 ? Math.sqrt(sumSq / (windowDays - 1)) : 0;
  const categoryDailyMean: Record<string, bigint> = {};
  for (const [k, v] of perCategory) if (v > 0n) categoryDailyMean[k] = divHalfEven(v, n);

  return {
    today,
    endDate,
    baseCurrency: info.base,
    decimals: info.baseDecimals,
    accountIds: [...idSet],
    horizonMonths: opts.horizonMonths,
    warnings: [...new Set(warnings)],
    input: {
      startDate: today,
      startBalances,
      horizonDays,
      scheduled,
      variableDailyMean: mean,
      variableDailyStd: BigInt(Math.round(std)),
      categoryDailyMean,
    },
  };
}

export type BaselineForecast = Omit<ForecastBundle, "input"> & {
  startBalance: bigint;
  /** Mean variable spend per day (positive). */
  variableDailyMean: bigint;
  result: ForecastResult;
};

export const baselineForecast = defineService({
  name: "forecast.baseline",
  action: "forecast.read",
  write: false,
  input: forecastOptions,
  async handler(ctx, input, tx): Promise<BaselineForecast> {
    const { input: fi, ...meta } = await loadForecastInput(tx, ctx, input);
    return {
      ...meta,
      startBalance: Object.values(fi.startBalances).reduce((s, v) => s + v, 0n),
      variableDailyMean: fi.variableDailyMean,
      result: forecast(fi),
    };
  },
});
