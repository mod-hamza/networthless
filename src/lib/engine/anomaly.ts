/**
 * Robust outlier detection: median / MAD modified z-score (Iglewicz-Hoaglin).
 * z = 0.6745 * (x - median) / MAD. If MAD is 0 (more than half the history identical) fall back to
 * z = (x - median) / (1.253314 * meanAbsDev); if that is also 0, any different value is +/-Infinity.
 * Plain numbers on purpose: this is a statistic, not money. Convert bigint with Number() at the call site (or use *Minor).
 */
export const DEFAULT_Z_THRESHOLD = 3.5;

export function median(values: number[]): number {
  if (values.length === 0) throw new RangeError("median of empty list");
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function mad(values: number[], med: number = median(values)): number {
  return median(values.map((v) => Math.abs(v - med)));
}

export function robustZ(x: number, history: number[]): number {
  const med = median(history);
  const m = mad(history, med);
  if (m > 0) return (0.6745 * (x - med)) / m;
  const meanDev = history.reduce((s, v) => s + Math.abs(v - med), 0) / history.length;
  if (meanDev > 0) return (x - med) / (1.253314 * meanDev);
  return x === med ? 0 : x > med ? Infinity : -Infinity;
}

export function isAnomaly(x: number, history: number[], threshold: number = DEFAULT_Z_THRESHOLD): boolean {
  if (history.length < 3) return false;
  return Math.abs(robustZ(x, history)) > threshold;
}

export type AnomalyFlag = { index: number; value: number; z: number; flagged: boolean };

/** Scores every value against the whole series (needs >= 3 points, else nothing is flagged). */
export function flagAnomalies(values: number[], threshold: number = DEFAULT_Z_THRESHOLD): AnomalyFlag[] {
  const enough = values.length >= 3;
  return values.map((value, index) => {
    const z = enough ? robustZ(value, values) : 0;
    return { index, value, z, flagged: enough && Math.abs(z) > threshold };
  });
}

/** Same as isAnomaly for bigint minor units; compares magnitudes so outflows and inflows behave alike. */
export function isAnomalyMinor(x: bigint, history: bigint[], threshold: number = DEFAULT_Z_THRESHOLD): boolean {
  return isAnomaly(Math.abs(Number(x)), history.map((h) => Math.abs(Number(h))), threshold);
}
