import { TZDate } from "@date-fns/tz";

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/**
 * If `now` falls inside the quiet window (household timezone, may wrap midnight), returns the instant the window
 * ends. Otherwise null. Start == end means no quiet hours.
 */
export function quietUntil(now: Date, tz: string, start: string | null, end: string | null): Date | null {
  if (!start || !end || !HHMM.test(start) || !HHMM.test(end)) return null;
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === e) return null;
  const local = new TZDate(now, tz);
  const m = local.getHours() * 60 + local.getMinutes();
  const inside = s < e ? m >= s && m < e : m >= s || m < e;
  if (!inside) return null;
  const nextDay = s > e && m >= s ? 1 : 0;
  const endLocal = new TZDate(local.getFullYear(), local.getMonth(), local.getDate() + nextDay, Math.floor(e / 60), e % 60, 0, 0, tz);
  return new Date(endLocal.getTime());
}
