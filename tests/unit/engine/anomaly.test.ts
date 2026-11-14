import { describe, expect, it } from "vitest";
import { flagAnomalies, isAnomaly, isAnomalyMinor, mad, median, robustZ } from "@/lib/engine";

describe("median / mad", () => {
  it("median handles odd, even, unsorted and single", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
    expect(median([-5, 5])).toBe(0);
  });
  it("median does not mutate input and rejects empty", () => {
    const v = [3, 1, 2];
    median(v);
    expect(v).toEqual([3, 1, 2]);
    expect(() => median([])).toThrow(RangeError);
  });
  it("mad is the median absolute deviation", () => {
    expect(mad([10, 12, 11, 13, 12, 11, 12])).toBe(1);
    expect(mad([5, 5, 5])).toBe(0);
  });
});

describe("robustZ", () => {
  const hist = [10, 12, 11, 13, 12, 11, 12]; // median 12, MAD 1
  it("scales by 0.6745 / MAD", () => {
    expect(robustZ(12, hist)).toBe(0);
    expect(robustZ(13, hist)).toBeCloseTo(0.6745, 6);
    expect(robustZ(30, hist)).toBeCloseTo(0.6745 * 18, 6);
    expect(robustZ(6, hist)).toBeCloseTo(-0.6745 * 6, 6);
  });
  it("is robust to the outlier it is scoring (outlier in history barely moves the median)", () => {
    expect(robustZ(1000, [...hist, 1000])).toBeGreaterThan(100);
  });
  it("falls back to mean absolute deviation when MAD is 0", () => {
    // median 5, MAD 0, meanDev 0.8 => z = 4 / (1.253314 * 0.8)
    expect(robustZ(9, [5, 5, 5, 5, 9])).toBeCloseTo(4 / (1.253314 * 0.8), 6);
  });
  it("returns +/-Infinity for a different value against a constant history", () => {
    expect(robustZ(5, [5, 5, 5])).toBe(0);
    expect(robustZ(6, [5, 5, 5])).toBe(Infinity);
    expect(robustZ(4, [5, 5, 5])).toBe(-Infinity);
  });
});

describe("isAnomaly / flagAnomalies", () => {
  const hist = [10, 12, 11, 13, 12, 11, 12];
  it("flags beyond the threshold in either direction", () => {
    expect(isAnomaly(30, hist)).toBe(true);
    expect(isAnomaly(-20, hist)).toBe(true);
    expect(isAnomaly(14, hist)).toBe(false);
    expect(isAnomaly(14, hist, 0.5)).toBe(true);
  });
  it("needs at least 3 history points", () => {
    expect(isAnomaly(1000, [1, 2])).toBe(false);
    expect(isAnomaly(1000, [])).toBe(false);
  });
  it("flags only the outlier in a series", () => {
    const f = flagAnomalies([10, 11, 12, 10, 11, 100]);
    expect(f.filter((x) => x.flagged).map((x) => x.index)).toEqual([5]);
    expect(f[5]!.z).toBeCloseTo(0.6745 * 89, 6);
    expect(f).toHaveLength(6);
  });
  it("flags nothing for short series", () => {
    expect(flagAnomalies([1, 1000]).every((x) => !x.flagged)).toBe(true);
    expect(flagAnomalies([])).toEqual([]);
  });
  it("isAnomalyMinor compares magnitudes of bigint minor units", () => {
    const h = [-1000n, -1100n, -1050n, -1020n];
    expect(isAnomalyMinor(-9000n, h)).toBe(true);
    expect(isAnomalyMinor(9000n, h)).toBe(true);
    expect(isAnomalyMinor(-1060n, h)).toBe(false);
  });
});
