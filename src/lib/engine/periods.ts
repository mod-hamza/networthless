import { addDays, daysInMonth, diffDays, fmtDate, parseDate, weekday } from "./cal";

/** Budget period generation (PRD 6.5). Ranges are inclusive on both ends, "YYYY-MM-DD", zone-free. */
export type PeriodRange = { start: string; end: string };

export type PeriodSpec =
  | { type: "monthly" }
  /** day 1..31; short months clamp to their last day (day 31 in Feb starts on Feb 28/29). */
  | { type: "custom_day"; day: number }
  /** firstDayOfWeek 0=Sun..6=Sat, default 1 (Monday). */
  | { type: "weekly"; firstDayOfWeek?: number }
  /** Every 14 days counted from `anchor` (a period start). */
  | { type: "biweekly"; anchor: string }
  | { type: "custom_range"; start: string; end: string };

function startWithDay(y: number, m: number, day: number): string {
  return fmtDate(y, m, Math.min(day, daysInMonth(y, m)));
}

function shiftMonth(y: number, m: number, n: number) {
  const idx = y * 12 + (m - 1) + n;
  return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
}

function assertDay(d: number) {
  if (!Number.isInteger(d) || d < 1 || d > 31) throw new RangeError("custom_day day must be 1..31");
}

/** The period containing `date`. */
export function periodContaining(spec: PeriodSpec, date: string): PeriodRange {
  const { y, m } = parseDate(date);
  switch (spec.type) {
    case "monthly":
      return { start: fmtDate(y, m, 1), end: fmtDate(y, m, daysInMonth(y, m)) };
    case "custom_day": {
      assertDay(spec.day);
      let sy = y;
      let sm = m;
      if (date < startWithDay(y, m, spec.day)) ({ y: sy, m: sm } = shiftMonth(y, m, -1));
      const start = startWithDay(sy, sm, spec.day);
      const nx = shiftMonth(sy, sm, 1);
      return { start, end: addDays(startWithDay(nx.y, nx.m, spec.day), -1) };
    }
    case "weekly": {
      const fdow = spec.firstDayOfWeek ?? 1;
      if (!Number.isInteger(fdow) || fdow < 0 || fdow > 6) throw new RangeError("firstDayOfWeek must be 0..6");
      const start = addDays(date, -((weekday(date) - fdow + 7) % 7));
      return { start, end: addDays(start, 6) };
    }
    case "biweekly": {
      parseDate(spec.anchor);
      const start = addDays(spec.anchor, Math.floor(diffDays(date, spec.anchor) / 14) * 14);
      return { start, end: addDays(start, 13) };
    }
    case "custom_range":
      parseDate(spec.start);
      parseDate(spec.end);
      if (spec.end < spec.start) throw new RangeError("custom_range end before start");
      return { start: spec.start, end: spec.end };
  }
}

/** `count` consecutive periods, the first one containing `from`. custom_range always yields exactly its one range. */
export function generatePeriods(spec: PeriodSpec, from: string, count: number): PeriodRange[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError("count must be a non-negative integer");
  if (spec.type === "custom_range") return count === 0 ? [] : [periodContaining(spec, from)];
  const out: PeriodRange[] = [];
  let cur = periodContaining(spec, from);
  for (let i = 0; i < count; i++) {
    out.push(cur);
    cur = periodContaining(spec, addDays(cur.end, 1));
  }
  return out;
}

/** Index of the period containing `date`, or -1. */
export function periodIndexOf(periods: PeriodRange[], date: string): number {
  return periods.findIndex((p) => date >= p.start && date <= p.end);
}
