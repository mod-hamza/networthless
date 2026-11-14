import { addDays } from "./cal";
import { divHalfEven } from "./debt";
import { occurrences, type RecurrenceRule } from "./recurrence";

/**
 * Cash-flow forecast + what-if scenarios (PRD 6.7). Money = bigint minor units, signed (negative = outflow).
 * Day t (1-based count of days elapsed, inclusive) is date startDate + t - 1. Balances are as of the START of
 * startDate; scheduled items dated on a day apply that day. Variable spend: `variableDailyMean` (positive = spend per
 * day) is subtracted every day; the band is +/- 1.28 * std * sqrt(t) (about an 80% interval), applied to the total.
 */
export type ScheduledItem = { date: string; amount: bigint; accountId: string; sourceId?: string };

export type ForecastInput = {
  startDate: string;
  startBalances: Record<string, bigint>;
  horizonDays: number;
  scheduled: ScheduledItem[];
  variableDailyMean: bigint;
  variableDailyStd: bigint;
  /** Optional per-category share of variableDailyMean, used by category scenario adjustments. */
  categoryDailyMean?: Record<string, bigint>;
};

export type ForecastDay = {
  date: string;
  balance: bigint;
  low: bigint;
  high: bigint;
  /** Scheduled items only; variable spend is not attributed to accounts. */
  byAccount: Record<string, bigint>;
  negative: boolean;
  /** Pessimistic band edge below zero. */
  lowNegative: boolean;
};

export type ForecastResult = {
  days: ForecastDay[];
  negativeDates: string[];
  lowNegativeDates: string[];
  firstNegativeDate: string | null;
};

export const BAND_Z = 1.28;

export function forecast(input: ForecastInput): ForecastResult {
  const { startDate, horizonDays } = input;
  if (!Number.isInteger(horizonDays) || horizonDays < 0) throw new RangeError("horizonDays must be >= 0");
  if (input.variableDailyStd < 0n) throw new RangeError("variableDailyStd must be >= 0");
  const endDate = addDays(startDate, Math.max(horizonDays - 1, 0));
  const byDate = new Map<string, ScheduledItem[]>();
  for (const it of input.scheduled) {
    if (it.date < startDate || it.date > endDate) continue;
    const list = byDate.get(it.date);
    if (list) list.push(it);
    else byDate.set(it.date, [it]);
  }
  const acct: Record<string, bigint> = { ...input.startBalances };
  const std = Number(input.variableDailyStd);
  const days: ForecastDay[] = [];
  const negativeDates: string[] = [];
  const lowNegativeDates: string[] = [];
  for (let i = 0; i < horizonDays; i++) {
    const date = addDays(startDate, i);
    for (const it of byDate.get(date) ?? []) acct[it.accountId] = (acct[it.accountId] ?? 0n) + it.amount;
    const t = i + 1;
    const scheduledTotal = Object.values(acct).reduce((s, v) => s + v, 0n);
    const balance = scheduledTotal - input.variableDailyMean * BigInt(t);
    const band = BigInt(Math.round(BAND_Z * std * Math.sqrt(t)));
    const day: ForecastDay = {
      date,
      balance,
      low: balance - band,
      high: balance + band,
      byAccount: { ...acct },
      negative: balance < 0n,
      lowNegative: balance - band < 0n,
    };
    if (day.negative) negativeDates.push(date);
    if (day.lowNegative) lowNegativeDates.push(date);
    days.push(day);
  }
  return { days, negativeDates, lowNegativeDates, firstNegativeDate: negativeDates[0] ?? null };
}

export type Adjustment =
  /** pctBps: -1000 = 10% less spend in this category. */
  | { type: "category_pct"; categoryId: string; pctBps: number }
  /** dailyDelta: signed change in daily spend for the category. */
  | { type: "category_fixed"; categoryId: string; dailyDelta: bigint }
  | { type: "add_recurring"; rule: RecurrenceRule; amount: bigint; accountId: string; sourceId?: string }
  /** Drops scheduled items with this sourceId (optionally only from `fromDate`). */
  | { type: "remove_recurring"; sourceId: string; fromDate?: string }
  | { type: "one_off"; date: string; amount: bigint; accountId: string }
  /** Scales positive scheduled items (optionally only one sourceId) by pctBps. */
  | { type: "income_change"; pctBps: number; sourceId?: string }
  /** Cash outflow `amount` (positive) from accountId; monthly=true repeats monthly from `date`. */
  | { type: "extra_debt_payment"; accountId: string; amount: bigint; date: string; monthly?: boolean }
  /** Like debt payment; with toAccountId the money lands there (net zero in total). */
  | { type: "savings_contribution"; accountId: string; amount: bigint; date: string; monthly?: boolean; toAccountId?: string };

function endOf(input: ForecastInput): string {
  return addDays(input.startDate, Math.max(input.horizonDays - 1, 0));
}

function dates(input: ForecastInput, date: string, monthly?: boolean): string[] {
  const end = endOf(input);
  if (!monthly) return date >= input.startDate && date <= end ? [date] : [];
  return occurrences({ freq: "monthly", interval: 1, start: date }, input.startDate, end);
}

/** Returns new inputs with the adjustments applied in order. Never mutates `baseline`. */
export function applyScenario(baseline: ForecastInput, adjustments: Adjustment[]): ForecastInput {
  const out: ForecastInput = {
    ...baseline,
    startBalances: { ...baseline.startBalances },
    scheduled: baseline.scheduled.map((s) => ({ ...s })),
    categoryDailyMean: baseline.categoryDailyMean ? { ...baseline.categoryDailyMean } : undefined,
  };
  const bumpCategory = (id: string, delta: (cur: bigint) => bigint) => {
    const cats = (out.categoryDailyMean ??= {});
    const cur = cats[id] ?? 0n;
    let next = cur + delta(cur);
    if (next < 0n) next = 0n;
    cats[id] = next;
    out.variableDailyMean = out.variableDailyMean + (next - cur);
    if (out.variableDailyMean < 0n) out.variableDailyMean = 0n;
  };
  for (const adj of adjustments) {
    switch (adj.type) {
      case "category_pct":
        bumpCategory(adj.categoryId, (cur) => divHalfEven(cur * BigInt(adj.pctBps), 10_000n));
        break;
      case "category_fixed":
        bumpCategory(adj.categoryId, () => adj.dailyDelta);
        break;
      case "add_recurring":
        for (const date of occurrences(adj.rule, out.startDate, endOf(out))) {
          out.scheduled.push({ date, amount: adj.amount, accountId: adj.accountId, sourceId: adj.sourceId });
        }
        break;
      case "remove_recurring":
        out.scheduled = out.scheduled.filter(
          (s) => !(s.sourceId === adj.sourceId && (adj.fromDate === undefined || s.date >= adj.fromDate)),
        );
        break;
      case "one_off":
        out.scheduled.push({ date: adj.date, amount: adj.amount, accountId: adj.accountId });
        break;
      case "income_change":
        for (const s of out.scheduled) {
          if (s.amount > 0n && (adj.sourceId === undefined || s.sourceId === adj.sourceId)) {
            s.amount += divHalfEven(s.amount * BigInt(adj.pctBps), 10_000n);
          }
        }
        break;
      case "extra_debt_payment":
        for (const date of dates(out, adj.date, adj.monthly)) {
          out.scheduled.push({ date, amount: -adj.amount, accountId: adj.accountId });
        }
        break;
      case "savings_contribution":
        for (const date of dates(out, adj.date, adj.monthly)) {
          out.scheduled.push({ date, amount: -adj.amount, accountId: adj.accountId });
          if (adj.toAccountId !== undefined) out.scheduled.push({ date, amount: adj.amount, accountId: adj.toAccountId });
        }
        break;
    }
  }
  return out;
}
