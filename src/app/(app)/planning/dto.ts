import { addMonths } from "@/lib/engine/cal";
import type { ForecastDayProps } from "@/components/charts/forecast-chart";
import type { DebtPlanRun, MissingDebtInfo } from "@/server/services/debt-plans";
import type { BaselineForecast } from "@/server/services/forecast";
import type { CardCycleView, ExtraPaymentView } from "@/server/services/loans";
import type { ScenarioComparison, ScenarioRun, SeriesSummary } from "@/server/services/scenarios";

/** Everything crossing the server/client boundary here is plain JSON: bigints become minor-unit strings. */

export type Adj =
  | { type: "category_pct"; categoryId: string; pctBps: number }
  | { type: "category_fixed"; categoryId: string; dailyDelta: string }
  | { type: "add_recurring"; rule: { freq: "daily" | "weekly" | "monthly" | "yearly"; interval: number; start: string }; amount: string; accountId: string }
  | { type: "remove_recurring"; sourceId: string }
  | { type: "one_off"; date: string; amount: string; accountId: string }
  | { type: "income_change"; pctBps: number }
  | { type: "extra_debt_payment"; accountId: string; amount: string; date: string; monthly?: boolean }
  | { type: "savings_contribution"; accountId: string; amount: string; date: string; monthly?: boolean; toAccountId?: string };

export function jsonSafe<T>(v: unknown): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) as T;
}

export type ForecastDTO = {
  today: string;
  endDate: string;
  currency: string;
  decimals: number;
  horizonMonths: number;
  warnings: string[];
  startBalance: string;
  dailySpend: string;
  accountCount: number;
  days: ForecastDayProps[];
  firstNegativeDate: string | null;
  negativeDays: number;
};

export function toForecastDTO(f: BaselineForecast): ForecastDTO {
  return {
    today: f.today,
    endDate: f.endDate,
    currency: f.baseCurrency,
    decimals: f.decimals,
    horizonMonths: f.horizonMonths,
    warnings: f.warnings,
    startBalance: f.startBalance.toString(),
    dailySpend: f.variableDailyMean.toString(),
    accountCount: f.accountIds.length,
    days: f.result.days.map((d) => ({
      date: d.date,
      balance: d.balance.toString(),
      low: d.low.toString(),
      high: d.high.toString(),
      negative: d.negative,
    })),
    firstNegativeDate: f.result.firstNegativeDate,
    negativeDays: f.result.negativeDates.length,
  };
}

export type SeriesDTO = { balances: string[]; end: string; lowest: string; firstNegativeDate: string | null };

const series = (s: SeriesSummary): SeriesDTO => ({
  balances: s.result.days.map((d) => d.balance.toString()),
  end: s.endBalance.toString(),
  lowest: s.lowestBalance.toString(),
  firstNegativeDate: s.firstNegativeDate,
});

export type ScenarioRunDTO = {
  currency: string;
  decimals: number;
  horizonMonths: number;
  warnings: string[];
  days: ForecastDayProps[];
  baseline: SeriesDTO;
  scenario: SeriesDTO;
  endDelta: string;
};

export function toScenarioRunDTO(r: ScenarioRun): ScenarioRunDTO {
  return {
    currency: r.baseCurrency,
    decimals: r.decimals,
    horizonMonths: r.horizonMonths,
    warnings: r.warnings,
    days: r.baseline.result.days.map((d) => ({ date: d.date, balance: d.balance.toString(), low: d.low.toString(), high: d.high.toString(), negative: d.negative })),
    baseline: series(r.baseline),
    scenario: series(r.scenario),
    endDelta: r.endDelta.toString(),
  };
}

export type CompareDTO = {
  currency: string;
  decimals: number;
  horizonMonths: number;
  warnings: string[];
  days: ForecastDayProps[];
  baseline: SeriesDTO;
  scenarios: { id: string; name: string; series: SeriesDTO; endDelta: string }[];
};

export function toCompareDTO(c: ScenarioComparison): CompareDTO {
  return {
    currency: c.baseCurrency,
    decimals: c.decimals,
    horizonMonths: c.horizonMonths,
    warnings: c.warnings,
    days: c.baseline.result.days.map((d) => ({ date: d.date, balance: d.balance.toString(), low: d.low.toString(), high: d.high.toString(), negative: d.negative })),
    baseline: series(c.baseline),
    scenarios: c.scenarios.map((s) => ({ id: s.id, name: s.name, series: series(s.summary), endDelta: s.endDelta.toString() })),
  };
}

export type DebtLineDTO = {
  accountId: string;
  name: string;
  balance: string;
  aprBps: number;
  minPayment: string;
  payoffMonth: number | null;
  payoffDate: string | null;
  totalInterest: string;
  nonAmortizing: boolean;
  baselinePayoffDate: string | null;
};

export type DebtRunDTO = {
  currency: string;
  decimals: number;
  strategy: "snowball" | "avalanche" | "custom";
  missing: MissingDebtInfo[];
  months: number | null;
  baselineMonths: number | null;
  totalInterest: string | null;
  baselineInterest: string | null;
  monthsSaved: number | null;
  interestSaved: string | null;
  debts: DebtLineDTO[];
  chart: { dates: string[]; debts: { name: string; balances: string[] }[]; planTotal: string[]; baselineTotal: string[] } | null;
};

const CHART_CAP = 361;

export function toDebtRunDTO(r: DebtPlanRun): DebtRunDTO {
  const base = { currency: r.currency, decimals: r.decimals, strategy: r.strategy, missing: r.missing };
  if (!r.result) {
    return { ...base, months: null, baselineMonths: null, totalInterest: null, baselineInterest: null, monthsSaved: null, interestSaved: null, debts: [], chart: null };
  }
  const res = r.result;
  const len = Math.min(Math.max(res.totalBalances.length, res.baseline.totalBalances.length), CHART_CAP);
  const pad = (arr: bigint[]) => Array.from({ length: len }, (_, i) => (arr[i] ?? arr[arr.length - 1] ?? 0n).toString());
  const names = new Map(r.debts.map((d) => [d.accountId, d.name]));
  return {
    ...base,
    months: res.months,
    baselineMonths: res.baseline.months,
    totalInterest: res.totalInterest.toString(),
    baselineInterest: res.baseline.totalInterest.toString(),
    monthsSaved: res.monthsSaved,
    interestSaved: res.interestSaved?.toString() ?? null,
    debts: r.debts.map((d) => ({
      accountId: d.accountId,
      name: d.name,
      balance: d.balance.toString(),
      aprBps: d.aprBps,
      minPayment: d.minPayment.toString(),
      payoffMonth: d.payoffMonth,
      payoffDate: d.payoffDate,
      totalInterest: d.totalInterest.toString(),
      nonAmortizing: d.nonAmortizing,
      baselinePayoffDate: d.baselinePayoffDate,
    })),
    chart: {
      dates: Array.from({ length: len }, (_, i) => addMonths(r.today, i)),
      debts: res.order.map((id) => ({ name: names.get(id) ?? "Debt", balances: pad(res.balances[id] ?? []) })),
      planTotal: pad(res.totalBalances),
      baselineTotal: pad(res.baseline.totalBalances),
    },
  };
}

export type LoanSimDTO = {
  currency: string;
  decimals: number;
  balance: string;
  payment: string;
  aprBps: number;
  nonAmortizing: boolean;
  baselineMonths: number | null;
  baselineInterest: string | null;
  baselinePayoffDate: string | null;
  newMonths: number | null;
  newInterest: string | null;
  newPayoffDate: string | null;
  monthsSaved: number | null;
  interestSaved: string | null;
};

export function toLoanSimDTO(v: ExtraPaymentView): LoanSimDTO {
  const r = v.result;
  return {
    currency: v.currency,
    decimals: v.decimals,
    balance: v.balance.toString(),
    payment: v.payment.toString(),
    aprBps: v.aprBps,
    nonAmortizing: r.nonAmortizing,
    baselineMonths: r.baselineMonths,
    baselineInterest: r.baselineInterest?.toString() ?? null,
    baselinePayoffDate: v.baselinePayoffDate,
    newMonths: r.newPayoffMonth,
    newInterest: r.newInterest?.toString() ?? null,
    newPayoffDate: v.newPayoffDate,
    monthsSaved: r.monthsSaved,
    interestSaved: r.interestSaved?.toString() ?? null,
  };
}

export type CardCycleDTO = {
  currency: string;
  decimals: number;
  lastStatementDate: string;
  nextStatementDate: string;
  nextDueDate: string;
  daysUntilDue: number;
  currentCycleSpend: string;
  statementBalance: string;
  balanceOwed: string;
  creditLimit: string | null;
  utilizationBps: number | null;
};

export function toCardCycleDTO(c: CardCycleView): CardCycleDTO {
  return jsonSafe<CardCycleDTO>(c);
}
