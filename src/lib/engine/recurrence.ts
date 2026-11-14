import { addDays, addMonths, daysInMonth, fmtDate, parseDate, weekday } from "./cal";

/**
 * Recurrence rules (PRD 6.4). Dates are "YYYY-MM-DD". Weekdays: 0=Sun..6=Sat.
 * - daily: every `interval` days from start.
 * - weekly: every `interval` weeks (weeks start Monday, anchored at the week of `start`); on byWeekday
 *   (default: start's weekday).
 * - monthly: every `interval` months from start's month; day = byMonthDay (list ok; -1 = last day) or start's day.
 *   Days past the month's end clamp to its last day (31st -> Feb 28/29, Apr 30). Anchored to start, so no drift.
 * - yearly: every `interval` years in start's month; day as monthly. Feb 29 clamps to Feb 28 in non-leap years.
 * `count` counts occurrences from `start` (not from the query window); `until` is inclusive.
 * Nothing occurs before `start`.
 */
export type RecurrenceRule = {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  byWeekday?: number[];
  byMonthDay?: number | number[];
  start: string;
  until?: string;
  count?: number;
};

const MAX_PERIODS = 200_000;

function monthDays(y: number, m: number, spec: number[]): number[] {
  const dim = daysInMonth(y, m);
  const set = new Set<number>();
  for (const d of spec) {
    if (!Number.isInteger(d) || d === 0 || d < -31 || d > 31) throw new RangeError(`Invalid byMonthDay ${d}`);
    set.add(d < 0 ? Math.max(1, dim + 1 + d) : Math.min(d, dim));
  }
  return [...set].sort((a, b) => a - b);
}

export function occurrences(rule: RecurrenceRule, from: string, to: string): string[] {
  if (!Number.isInteger(rule.interval) || rule.interval < 1) throw new RangeError("interval must be >= 1");
  if (rule.count !== undefined && (!Number.isInteger(rule.count) || rule.count < 0)) {
    throw new RangeError("count must be >= 0");
  }
  const start = rule.start;
  const s = parseDate(start);
  parseDate(from);
  parseDate(to);
  const last = rule.until !== undefined && rule.until < to ? rule.until : to;
  if (rule.count === 0 || last < from) return [];

  const mdSpec =
    rule.byMonthDay === undefined ? [s.d] : Array.isArray(rule.byMonthDay) ? rule.byMonthDay : [rule.byMonthDay];
  const wdSpec = rule.byWeekday?.length ? [...new Set(rule.byWeekday)] : [weekday(start)];
  for (const w of wdSpec) if (!Number.isInteger(w) || w < 0 || w > 6) throw new RangeError(`Invalid weekday ${w}`);
  // Monday-first ordering within a week.
  const wdOffsets = wdSpec.map((w) => (w + 6) % 7).sort((a, b) => a - b);
  const weekBase = addDays(start, -((weekday(start) + 6) % 7));

  /** Candidate dates of period k, ascending. */
  const period = (k: number): { dates: string[]; first: string } => {
    switch (rule.freq) {
      case "daily": {
        const d = addDays(start, k * rule.interval);
        return { dates: [d], first: d };
      }
      case "weekly": {
        const base = addDays(weekBase, k * rule.interval * 7);
        return { dates: wdOffsets.map((o) => addDays(base, o)), first: base };
      }
      case "monthly": {
        const ms = addMonths(fmtDate(s.y, s.m, 1), k * rule.interval);
        const { y, m } = parseDate(ms);
        const dates = monthDays(y, m, mdSpec).map((d) => fmtDate(y, m, d));
        return { dates, first: ms };
      }
      case "yearly": {
        const y = s.y + k * rule.interval;
        const dates = monthDays(y, s.m, mdSpec).map((d) => fmtDate(y, s.m, d));
        return { dates, first: fmtDate(y, s.m, 1) };
      }
    }
  };

  const out: string[] = [];
  let emitted = 0;
  for (let k = 0; k < MAX_PERIODS; k++) {
    const { dates, first } = period(k);
    if (first > last) break;
    for (const d of dates) {
      if (d < start) continue;
      if (rule.count !== undefined && emitted >= rule.count) return out;
      if (d > last) return out;
      emitted++;
      if (d >= from) out.push(d);
    }
    if (rule.count !== undefined && emitted >= rule.count) break;
  }
  return out;
}
