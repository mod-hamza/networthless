import { addDays, addMonths, daysInMonth, diffDays, fmtDate, parseDate, type DateStr } from "@/lib/engine/cal";

/** Pure income and allocation math. No I/O. */

export function divHalfEven(a: bigint, b: bigint): bigint {
  const neg = a < 0n !== b < 0n;
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  let q = x / y;
  const r2 = (x % y) * 2n;
  if (r2 > y || (r2 === y && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

/* ------------------------------------------------------------------ */
/* allocation                                                          */
/* ------------------------------------------------------------------ */

export type AllocTarget = {
  /** Fixed amount in minor units (string). Exactly one of fixed / percent. */
  fixedAmount?: string | null;
  /** Percent of the remainder after fixed amounts, decimal string up to 4 places, e.g. "12.5". */
  percent?: string | null;
  /** Target cannot receive money (e.g. currency mismatch): gets 0 and stays in the remainder. */
  skip?: boolean;
};

/** "12.5" -> 125000n (1e4 scale). null when malformed. */
export function percentToScaled(p: string): bigint | null {
  const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(p.trim());
  if (!m) return null;
  return BigInt(m[1]) * 10_000n + BigInt((m[2] ?? "").padEnd(4, "0"));
}

/**
 * Fixed amounts first, in order (each capped by what is left). Then each percent applies to the
 * remainder left after all fixed amounts (not compounding), capped by what is left. Rest = unassigned.
 */
export function computeAllocation(total: bigint, targets: AllocTarget[]): { amounts: bigint[]; unassigned: bigint; capped: boolean[] } {
  const amounts = targets.map(() => 0n);
  const capped = targets.map(() => false);
  let remaining = total > 0n ? total : 0n;
  targets.forEach((t, i) => {
    if (t.skip || t.fixedAmount == null) return;
    const want = BigInt(t.fixedAmount);
    const give = want > remaining ? remaining : want;
    capped[i] = give < want;
    amounts[i] = give;
    remaining -= give;
  });
  const base = remaining;
  targets.forEach((t, i) => {
    if (t.skip || t.fixedAmount != null || t.percent == null) return;
    const scaled = percentToScaled(t.percent);
    if (scaled === null) return;
    const want = divHalfEven(base * scaled, 1_000_000n);
    const give = want > remaining ? remaining : want;
    capped[i] = give < want;
    amounts[i] = give;
    remaining -= give;
  });
  return { amounts, unassigned: remaining, capped };
}

/* ------------------------------------------------------------------ */
/* income sources                                                      */
/* ------------------------------------------------------------------ */

export type SourceSchedule = {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  intervalCount: number;
  dayOfMonth: number | null;
  /** Anchor date: when the schedule started (source creation date). */
  anchor: DateStr;
};

export const MAX_PERIOD_DAYS = 3660;

/** Number of scheduled paydays in [from, to] inclusive. */
export function expectedOccurrences(s: SourceSchedule, from: DateStr, to: DateStr): number {
  if (to < from) return 0;
  const interval = Math.max(1, s.intervalCount);
  if (s.frequency === "daily" || s.frequency === "weekly") {
    const step = s.frequency === "daily" ? interval : 7 * interval;
    const days = diffDays(to, from);
    let n = 0;
    for (let i = 0; i <= days; i++) {
      const d = addDays(from, i);
      const off = diffDays(s.anchor, d);
      if (((off % step) + step) % step === 0) n++;
    }
    return n;
  }
  const a = parseDate(s.anchor);
  const f = parseDate(from);
  const t = parseDate(to);
  const stepMonths = s.frequency === "yearly" ? 12 * interval : interval;
  let n = 0;
  let y = f.y;
  let m = f.m;
  for (; y < t.y || (y === t.y && m <= t.m); ) {
    const curY = y;
    const curM = m;
    if (m === 12) {
      y += 1;
      m = 1;
    } else m += 1;
    const monthsFromAnchor = (curY - a.y) * 12 + (curM - a.m);
    if (((monthsFromAnchor % stepMonths) + stepMonths) % stepMonths !== 0) continue;
    const day = Math.min(s.dayOfMonth ?? (s.frequency === "yearly" ? a.d : 1), daysInMonth(curY, curM));
    const d = fmtDate(curY, curM, day);
    if (d >= from && d <= to) n++;
  }
  return n;
}

export type MatchableSource = { id: string; name: string; accountId: string | null };
export type MatchableIncome = { payee: string | null; rawPayee: string | null; accountId: string };

/**
 * Assign an income transaction to at most one source. Payee name match wins (payee or raw payee
 * contains the source name, or the reverse). Otherwise the first source bound to the same account,
 * but only when no source matches by name anywhere.
 */
export function assignIncomeSource<S extends MatchableSource>(sources: S[], t: MatchableIncome): S | null {
  const texts = [t.payee, t.rawPayee].filter((x): x is string => !!x).map((x) => x.trim().toLowerCase());
  const byName = sources.find((s) => {
    const n = s.name.trim().toLowerCase();
    return n !== "" && texts.some((x) => x.includes(n) || n.includes(x));
  });
  if (byName) return byName;
  return sources.find((s) => s.accountId && s.accountId === t.accountId) ?? null;
}

/** Window [start, end] of `months` full months before `from`. */
export function trailingWindow(from: DateStr, months: number): { start: DateStr; end: DateStr } {
  return { start: addMonths(from, -months), end: addDays(from, -1) };
}
