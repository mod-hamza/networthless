import { TZDate } from "@date-fns/tz";
import {
  addDays,
  addMonths,
  addWeeks,
  addYears,
  endOfDay,
  format as fmt,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from "date-fns";

/**
 * Date rules: transaction dates are plain "YYYY-MM-DD" strings (no zone).
 * Timestamps are UTC instants. The household timezone decides which calendar day / period an instant falls in.
 */
export type Period = "day" | "week" | "month" | "year";
export type WeekStart = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Calendar date ("YYYY-MM-DD") of an instant in the given zone. */
export function todayInTz(tz: string, now: Date = new Date()): string {
  return fmt(new TZDate(now, tz), "yyyy-MM-dd");
}

/** Start (inclusive) and end (exclusive) instants of the period containing `now`, in the zone. */
export function periodRange(
  period: Period,
  tz: string,
  opts: { now?: Date; firstDayOfWeek?: WeekStart; offset?: number } = {},
): { start: Date; end: Date } {
  const now = new TZDate(opts.now ?? new Date(), tz);
  const o = opts.offset ?? 0;
  const wso = opts.firstDayOfWeek ?? 1;
  let start: Date;
  let next: Date;
  switch (period) {
    case "day":
      start = addDays(startOfDay(now), o);
      next = addDays(start, 1);
      break;
    case "week":
      start = addWeeks(startOfWeek(now, { weekStartsOn: wso }), o);
      next = addWeeks(start, 1);
      break;
    case "month":
      start = addMonths(startOfMonth(now), o);
      next = addMonths(start, 1);
      break;
    case "year":
      start = addYears(startOfYear(now), o);
      next = addYears(start, 1);
      break;
  }
  return { start: new Date(start.getTime()), end: new Date(next.getTime()) };
}

/** First and last calendar day ("YYYY-MM-DD", both inclusive) of the period containing `now`. */
export function periodDates(
  period: Period,
  tz: string,
  opts: { now?: Date; firstDayOfWeek?: WeekStart; offset?: number } = {},
): { from: string; to: string } {
  const { start, end } = periodRange(period, tz, opts);
  const s = new TZDate(start, tz);
  const last = endOfDay(addDays(new TZDate(end, tz), -1));
  return { from: fmt(s, "yyyy-MM-dd"), to: fmt(new TZDate(last, tz), "yyyy-MM-dd") };
}
