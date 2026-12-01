import { periodDates, type WeekStart } from "@/lib/dates";

export const PERIODS = [
  { value: "this-month", label: "This month", months: 1, offset: 0 },
  { value: "last-month", label: "Last month", months: 1, offset: -1 },
  { value: "3m", label: "Last 3 months", months: 3, offset: 0 },
  { value: "6m", label: "Last 6 months", months: 6, offset: 0 },
  { value: "12m", label: "Last 12 months", months: 12, offset: 0 },
] as const;
export type PeriodValue = (typeof PERIODS)[number]["value"];
export const DEFAULT_PERIOD: PeriodValue = "this-month";

export function parsePeriod(raw: string | string[] | undefined): PeriodValue {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return PERIODS.find((p) => p.value === v)?.value ?? DEFAULT_PERIOD;
}

/** Calendar range in the household zone. Multi-month periods end with the current month. */
export function resolvePeriod(value: PeriodValue, tz: string, firstDayOfWeek: number) {
  const p = PERIODS.find((x) => x.value === value)!;
  const opts = { firstDayOfWeek: firstDayOfWeek as WeekStart };
  const from = periodDates("month", tz, { ...opts, offset: p.offset - (p.months - 1) }).from;
  const to = periodDates("month", tz, { ...opts, offset: p.offset }).to;
  return {
    value,
    label: p.label,
    dateFrom: from,
    dateTo: to,
    granularity: p.months <= 1 ? ("week" as const) : ("month" as const),
  };
}
export type ResolvedPeriod = ReturnType<typeof resolvePeriod>;
