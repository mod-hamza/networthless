import { describe, expect, it } from "vitest";
import { occurrences, type RecurrenceRule } from "@/lib/engine";

const all = (rule: RecurrenceRule, to = "2035-12-31") => occurrences(rule, rule.start, to);

describe("daily", () => {
  it("steps by interval", () => {
    expect(occurrences({ freq: "daily", interval: 3, start: "2026-01-01" }, "2026-01-01", "2026-01-10")).toEqual([
      "2026-01-01", "2026-01-04", "2026-01-07", "2026-01-10",
    ]);
  });
  it("respects the query window (inclusive) and start", () => {
    const rule: RecurrenceRule = { freq: "daily", interval: 1, start: "2026-01-03" };
    expect(occurrences(rule, "2026-01-05", "2026-01-05")).toEqual(["2026-01-05"]);
    expect(occurrences(rule, "2025-12-01", "2026-01-04")).toEqual(["2026-01-03", "2026-01-04"]);
    expect(occurrences(rule, "2026-02-01", "2026-01-01")).toEqual([]);
  });
  it("crosses a leap day", () => {
    expect(occurrences({ freq: "daily", interval: 1, start: "2028-02-28" }, "2028-02-28", "2028-03-01")).toEqual([
      "2028-02-28", "2028-02-29", "2028-03-01",
    ]);
  });
});

describe("weekly", () => {
  it("defaults to the start weekday", () => {
    expect(all({ freq: "weekly", interval: 2, start: "2026-01-01", until: "2026-02-01" })).toEqual([
      "2026-01-01", "2026-01-15", "2026-01-29",
    ]);
  });
  it("supports multiple weekdays and skips days before start", () => {
    // start is a Thursday; Mon/Wed of that week come before it.
    expect(occurrences({ freq: "weekly", interval: 1, byWeekday: [3, 1], start: "2026-01-01" }, "2026-01-01", "2026-01-14")).toEqual([
      "2026-01-05", "2026-01-07", "2026-01-12", "2026-01-14",
    ]);
  });
  it("keeps Sunday in the Monday-first week and honors interval 2", () => {
    expect(occurrences({ freq: "weekly", interval: 2, byWeekday: [0, 1], start: "2026-01-01" }, "2026-01-01", "2026-01-31")).toEqual([
      "2026-01-04", "2026-01-12", "2026-01-18", "2026-01-26",
    ]);
  });
  it("rejects invalid weekdays", () => {
    expect(() => occurrences({ freq: "weekly", interval: 1, byWeekday: [7], start: "2026-01-01" }, "2026-01-01", "2026-02-01")).toThrow();
  });
});

describe("monthly", () => {
  it("clamps the 31st in short months without drifting", () => {
    expect(all({ freq: "monthly", interval: 1, start: "2026-01-31", count: 5 })).toEqual([
      "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31",
    ]);
  });
  it("uses Feb 29 in leap years", () => {
    expect(all({ freq: "monthly", interval: 1, start: "2028-01-31", count: 2 })).toEqual(["2028-01-31", "2028-02-29"]);
  });
  it("handles day 30 and 29 in February", () => {
    expect(all({ freq: "monthly", interval: 1, start: "2026-01-30", count: 2 })[1]).toBe("2026-02-28");
    expect(all({ freq: "monthly", interval: 1, start: "2026-01-29", count: 2 })[1]).toBe("2026-02-28");
    expect(all({ freq: "monthly", interval: 1, start: "2028-01-29", count: 2 })[1]).toBe("2028-02-29");
  });
  it("supports byMonthDay = -1 (last day)", () => {
    expect(occurrences({ freq: "monthly", interval: 1, byMonthDay: -1, start: "2026-01-15" }, "2026-01-01", "2026-04-30")).toEqual([
      "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30",
    ]);
    expect(occurrences({ freq: "monthly", interval: 1, byMonthDay: -1, start: "2028-02-01" }, "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });
  it("supports multiple month days and overrides the start day", () => {
    expect(occurrences({ freq: "monthly", interval: 1, byMonthDay: [15, 1], start: "2026-01-10" }, "2026-01-01", "2026-02-28")).toEqual([
      "2026-01-15", "2026-02-01", "2026-02-15",
    ]);
    expect(occurrences({ freq: "monthly", interval: 1, byMonthDay: 15, start: "2026-01-31" }, "2026-01-01", "2026-03-31")).toEqual([
      "2026-02-15", "2026-03-15",
    ]);
  });
  it("supports interval > 1", () => {
    expect(all({ freq: "monthly", interval: 3, start: "2026-01-31", count: 3 })).toEqual(["2026-01-31", "2026-04-30", "2026-07-31"]);
  });
  it("rolls over the year", () => {
    expect(all({ freq: "monthly", interval: 1, start: "2026-11-15", count: 3 })).toEqual(["2026-11-15", "2026-12-15", "2027-01-15"]);
  });
});

describe("yearly", () => {
  it("clamps Feb 29 in non-leap years", () => {
    expect(all({ freq: "yearly", interval: 1, start: "2028-02-29", until: "2032-12-31" })).toEqual([
      "2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29",
    ]);
  });
  it("supports interval and byMonthDay", () => {
    expect(all({ freq: "yearly", interval: 2, start: "2026-03-10", count: 3 })).toEqual(["2026-03-10", "2028-03-10", "2030-03-10"]);
    expect(all({ freq: "yearly", interval: 1, byMonthDay: -1, start: "2026-02-01", count: 3 })).toEqual([
      "2026-02-28", "2027-02-28", "2028-02-29",
    ]);
  });
});

describe("count / until", () => {
  it("counts from start, not from the window", () => {
    const rule: RecurrenceRule = { freq: "monthly", interval: 1, start: "2026-01-31", count: 3 };
    expect(occurrences(rule, "2026-02-01", "2026-12-31")).toEqual(["2026-02-28", "2026-03-31"]);
    expect(occurrences({ ...rule, count: 0 }, "2026-01-01", "2026-12-31")).toEqual([]);
  });
  it("until is inclusive", () => {
    expect(all({ freq: "daily", interval: 1, start: "2026-01-01", until: "2026-01-03" })).toHaveLength(3);
    expect(all({ freq: "daily", interval: 1, start: "2026-01-01", until: "2025-12-31" })).toEqual([]);
  });
  it("count and until together: whichever ends first", () => {
    expect(all({ freq: "daily", interval: 1, start: "2026-01-01", count: 10, until: "2026-01-04" })).toHaveLength(4);
    expect(all({ freq: "daily", interval: 1, start: "2026-01-01", count: 2, until: "2026-01-04" })).toHaveLength(2);
  });
  it("rejects bad interval", () => {
    expect(() => occurrences({ freq: "daily", interval: 0, start: "2026-01-01" }, "2026-01-01", "2026-01-02")).toThrow(RangeError);
  });
});
