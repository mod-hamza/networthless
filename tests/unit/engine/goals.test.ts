import { describe, expect, it } from "vitest";
import {
  milestonesCrossed,
  monthsBetween,
  progressBps,
  projectedCompletion,
  requiredContribution,
  requiredMonthlyContribution,
  sinkingFundSuggestion,
} from "@/lib/engine";

describe("monthsBetween", () => {
  it("counts whole months", () => {
    expect(monthsBetween("2026-01-15", "2026-04-15")).toBe(3);
    expect(monthsBetween("2026-01-15", "2026-04-14")).toBe(2);
    expect(monthsBetween("2026-01-15", "2026-01-31")).toBe(0);
    expect(monthsBetween("2026-11-01", "2027-02-01")).toBe(3);
    expect(monthsBetween("2026-04-15", "2026-01-15")).toBe(-3);
  });
});

describe("requiredContribution / sinking fund", () => {
  it("divides the remainder evenly when exact", () => {
    expect(requiredContribution(100000n, 25000n, 6)).toBe(12500n);
    expect(sinkingFundSuggestion({ target: 100000n, saved: 25000n, periodsRemaining: 6 })).toBe(12500n);
  });
  it("rounds up so the target is met", () => {
    expect(requiredContribution(100000n, 25001n, 6)).toBe(12500n); // 74999 / 6 = 12499.83
    expect(requiredContribution(10n, 0n, 3)).toBe(4n);
    expect(4n * 3n >= 10n).toBe(true);
  });
  it("is zero once the target is reached or exceeded", () => {
    expect(requiredContribution(100n, 100n, 5)).toBe(0n);
    expect(requiredContribution(100n, 500n, 5)).toBe(0n);
  });
  it("puts the whole remainder due when no periods remain", () => {
    expect(requiredContribution(100n, 40n, 0)).toBe(60n);
    expect(requiredContribution(100n, 40n, -2)).toBe(60n);
    expect(sinkingFundSuggestion({ target: 100n, saved: 40n, periodsRemaining: 1 })).toBe(60n);
  });
  it("rejects fractional periods", () => {
    expect(() => requiredContribution(100n, 0n, 1.5)).toThrow(RangeError);
  });
  it("derives months from today and deadline", () => {
    expect(requiredMonthlyContribution({ target: 100000n, saved: 28000n, today: "2026-01-15", deadline: "2026-07-15" })).toBe(12000n);
    expect(requiredMonthlyContribution({ target: 100000n, saved: 28000n, today: "2026-01-15", deadline: "2026-01-20" })).toBe(72000n);
  });
});

describe("projectedCompletion", () => {
  it("projects months and a date", () => {
    expect(projectedCompletion({ target: 100000n, saved: 28000n, monthlyContribution: 10000n, today: "2026-01-15" })).toEqual({
      months: 8,
      date: "2026-09-15",
    });
  });
  it("rounds months up", () => {
    expect(projectedCompletion({ target: 100n, saved: 0n, monthlyContribution: 30n, today: "2026-01-01" })?.months).toBe(4);
  });
  it("clamps month-end dates", () => {
    expect(projectedCompletion({ target: 10n, saved: 0n, monthlyContribution: 10n, today: "2026-01-31" })).toEqual({
      months: 1,
      date: "2026-02-28",
    });
  });
  it("is immediate when reached and null when it never will be", () => {
    expect(projectedCompletion({ target: 100n, saved: 100n, monthlyContribution: 0n, today: "2026-01-01" })).toEqual({
      months: 0,
      date: "2026-01-01",
    });
    expect(projectedCompletion({ target: 100n, saved: 0n, monthlyContribution: 0n, today: "2026-01-01" })).toBeNull();
    expect(projectedCompletion({ target: 100n, saved: 0n, monthlyContribution: -5n, today: "2026-01-01" })).toBeNull();
  });
});

describe("milestonesCrossed", () => {
  it("returns milestones passed between old and new", () => {
    expect(milestonesCrossed(1000n, 200n, 600n)).toEqual([25, 50]);
    expect(milestonesCrossed(1000n, 0n, 1000n)).toEqual([25, 50, 75, 100]);
    expect(milestonesCrossed(1000n, 740n, 750n)).toEqual([75]);
  });
  it("counts landing exactly on a threshold, but only once", () => {
    expect(milestonesCrossed(1000n, 249n, 250n)).toEqual([25]);
    expect(milestonesCrossed(1000n, 250n, 260n)).toEqual([]);
  });
  it("returns nothing when no threshold is crossed or progress goes down", () => {
    expect(milestonesCrossed(1000n, 10n, 249n)).toEqual([]);
    expect(milestonesCrossed(1000n, 600n, 100n)).toEqual([]);
    expect(milestonesCrossed(1000n, 600n, 600n)).toEqual([]);
  });
  it("handles overshoot and degenerate targets", () => {
    expect(milestonesCrossed(1000n, 900n, 5000n)).toEqual([100]);
    expect(milestonesCrossed(0n, 0n, 100n)).toEqual([]);
  });
  it("uses exact integer math for odd targets", () => {
    // 25% of 7 = 1.75: 1 is below, 2 is above
    expect(milestonesCrossed(7n, 1n, 2n)).toEqual([25]);
    expect(milestonesCrossed(7n, 0n, 1n)).toEqual([]);
  });
});

describe("progressBps", () => {
  it("clamps to 0..10000", () => {
    expect(progressBps(1000n, 250n)).toBe(2500);
    expect(progressBps(1000n, -5n)).toBe(0);
    expect(progressBps(1000n, 2000n)).toBe(10000);
    expect(progressBps(0n, 5n)).toBe(0);
  });
});
