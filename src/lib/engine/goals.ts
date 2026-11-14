import { addMonths, parseDate } from "./cal";

/** Goal math (PRD 6.5 sinking funds, 6.7 goals). Money = bigint minor units; dates "YYYY-MM-DD". */

/** ceil(a / b) for a >= 0, b > 0. */
function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** Whole calendar months from `from` to `to`; a partial trailing month does not count. Negative if `to` is earlier. */
export function monthsBetween(from: string, to: string): number {
  const a = parseDate(from);
  const b = parseDate(to);
  let n = (b.y - a.y) * 12 + (b.m - a.m);
  if (n > 0 && b.d < a.d) n -= 1;
  if (n < 0 && b.d > a.d) n += 1;
  return n;
}

/**
 * Contribution per period needed to hit the target: ceil((target - saved) / periodsRemaining).
 * 0 when already reached. When periodsRemaining <= 0 the whole remainder is due now.
 */
export function requiredContribution(target: bigint, saved: bigint, periodsRemaining: number): bigint {
  const remaining = target - saved;
  if (remaining <= 0n) return 0n;
  if (!Number.isInteger(periodsRemaining)) throw new RangeError("periodsRemaining must be an integer");
  if (periodsRemaining <= 0) return remaining;
  return ceilDiv(remaining, BigInt(periodsRemaining));
}

/** Monthly contribution for a goal with a deadline. */
export function requiredMonthlyContribution(input: { target: bigint; saved: bigint; today: string; deadline: string }): bigint {
  return requiredContribution(input.target, input.saved, monthsBetween(input.today, input.deadline));
}

/** Sinking fund suggestion (target - saved) / periodsRemaining, rounded up so the target is actually met. */
export function sinkingFundSuggestion(input: { target: bigint; saved: bigint; periodsRemaining: number }): bigint {
  return requiredContribution(input.target, input.saved, input.periodsRemaining);
}

export type Completion = { months: number; date: string };

/** Months (and date) to reach target at a steady monthly contribution. null if it never will (contribution <= 0). */
export function projectedCompletion(input: {
  target: bigint;
  saved: bigint;
  monthlyContribution: bigint;
  today: string;
}): Completion | null {
  const remaining = input.target - input.saved;
  if (remaining <= 0n) return { months: 0, date: input.today };
  if (input.monthlyContribution <= 0n) return null;
  const months = Number(ceilDiv(remaining, input.monthlyContribution));
  return { months, date: addMonths(input.today, months) };
}

export const MILESTONES = [25, 50, 75, 100] as const;

/** Milestones with oldSaved < pct <= newSaved (progress only counted upward). */
export function milestonesCrossed(target: bigint, oldSaved: bigint, newSaved: bigint): number[] {
  if (target <= 0n) return [];
  return MILESTONES.filter((pct) => {
    const need = target * BigInt(pct);
    return oldSaved * 100n < need && newSaved * 100n >= need;
  });
}

/** Progress in basis points, clamped 0..10000. */
export function progressBps(target: bigint, saved: bigint): number {
  if (target <= 0n) return 0;
  if (saved <= 0n) return 0;
  if (saved >= target) return 10_000;
  return Number((saved * 10_000n) / target);
}
