/**
 * Pure calendar-date helpers on "YYYY-MM-DD" strings. No time zones, no Date-local math:
 * everything goes through UTC day numbers so DST can never matter.
 */
export type DateStr = string;

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

export function parseDate(s: DateStr): { y: number; m: number; d: number } {
  const match = RE.exec(s);
  if (!match) throw new RangeError(`Invalid date: ${s}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) throw new RangeError(`Invalid date: ${s}`);
  return { y, m, d };
}

export function fmtDate(y: number, m: number, d: number): DateStr {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Days since 1970-01-01 (UTC). */
export function toDayNumber(s: DateStr): number {
  const { y, m, d } = parseDate(s);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function fromDayNumber(n: number): DateStr {
  const dt = new Date(n * 86_400_000);
  return fmtDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDays(s: DateStr, n: number): DateStr {
  return fromDayNumber(toDayNumber(s) + n);
}

export function diffDays(a: DateStr, b: DateStr): number {
  return toDayNumber(a) - toDayNumber(b);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(s: DateStr): number {
  return (((toDayNumber(s) + 4) % 7) + 7) % 7;
}

/** Add months keeping day-of-month, clamped to the target month's last day (Jan 31 + 1 = Feb 28/29). */
export function addMonths(s: DateStr, n: number): DateStr {
  const { y, m, d } = parseDate(s);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return fmtDate(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function addYears(s: DateStr, n: number): DateStr {
  return addMonths(s, n * 12);
}
