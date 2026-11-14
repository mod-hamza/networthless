import { describe, expect, it } from "vitest";
import { addDays, generatePeriods, periodContaining, periodIndexOf, weekday, type PeriodSpec } from "@/lib/engine";

const r = (start: string, end: string) => ({ start, end });

describe("calendar helpers", () => {
  it("knows weekdays", () => {
    expect(weekday("2026-01-01")).toBe(4); // Thursday
    expect(weekday("1970-01-01")).toBe(4);
    expect(weekday("2024-02-29")).toBe(4);
  });
  it("adds days across month, year and leap boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("is unaffected by DST transition days", () => {
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09"); // US spring forward
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30"); // EU spring forward
    expect(addDays("2026-10-25", 1)).toBe("2026-10-26");
    expect(addDays("2026-11-01", -1)).toBe("2026-10-31");
  });
  it("rejects invalid dates", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("2026-2-3", 1)).toThrow(RangeError);
  });
});

describe("monthly", () => {
  it("covers calendar months incl. Feb and leap years", () => {
    expect(generatePeriods({ type: "monthly" }, "2026-02-15", 3)).toEqual([
      r("2026-02-01", "2026-02-28"),
      r("2026-03-01", "2026-03-31"),
      r("2026-04-01", "2026-04-30"),
    ]);
    expect(periodContaining({ type: "monthly" }, "2028-02-29")).toEqual(r("2028-02-01", "2028-02-29"));
    expect(periodContaining({ type: "monthly" }, "2100-02-10")).toEqual(r("2100-02-01", "2100-02-28")); // 2100 not leap
    expect(periodContaining({ type: "monthly" }, "2000-02-10")).toEqual(r("2000-02-01", "2000-02-29")); // 2000 leap
  });
  it("rolls over a year", () => {
    expect(generatePeriods({ type: "monthly" }, "2026-12-31", 2)).toEqual([
      r("2026-12-01", "2026-12-31"),
      r("2027-01-01", "2027-01-31"),
    ]);
  });
});

describe("custom_day", () => {
  const spec: PeriodSpec = { type: "custom_day", day: 25 };
  it("starts periods on the anchor day", () => {
    expect(periodContaining(spec, "2026-01-10")).toEqual(r("2025-12-25", "2026-01-24"));
    expect(periodContaining(spec, "2026-01-25")).toEqual(r("2026-01-25", "2026-02-24"));
    expect(periodContaining(spec, "2026-01-24")).toEqual(r("2025-12-25", "2026-01-24"));
    expect(generatePeriods(spec, "2026-01-30", 3)).toEqual([
      r("2026-01-25", "2026-02-24"),
      r("2026-02-25", "2026-03-24"),
      r("2026-03-25", "2026-04-24"),
    ]);
  });
  it("clamps short months (day 31)", () => {
    expect(generatePeriods({ type: "custom_day", day: 31 }, "2026-02-10", 4)).toEqual([
      r("2026-01-31", "2026-02-27"),
      r("2026-02-28", "2026-03-30"),
      r("2026-03-31", "2026-04-29"),
      r("2026-04-30", "2026-05-30"),
    ]);
  });
  it("clamps to Feb 29 in a leap year", () => {
    expect(generatePeriods({ type: "custom_day", day: 30 }, "2028-02-10", 2)).toEqual([
      r("2028-01-30", "2028-02-28"),
      r("2028-02-29", "2028-03-29"),
    ]);
  });
  it("day 1 equals monthly", () => {
    expect(generatePeriods({ type: "custom_day", day: 1 }, "2026-05-17", 3)).toEqual(
      generatePeriods({ type: "monthly" }, "2026-05-17", 3),
    );
  });
  it("rejects bad days", () => {
    expect(() => periodContaining({ type: "custom_day", day: 0 }, "2026-01-01")).toThrow(RangeError);
    expect(() => periodContaining({ type: "custom_day", day: 32 }, "2026-01-01")).toThrow(RangeError);
  });
});

describe("weekly", () => {
  it("defaults to Monday start", () => {
    expect(periodContaining({ type: "weekly" }, "2026-01-01")).toEqual(r("2025-12-29", "2026-01-04"));
    expect(periodContaining({ type: "weekly" }, "2026-01-05")).toEqual(r("2026-01-05", "2026-01-11"));
    expect(periodContaining({ type: "weekly" }, "2026-01-11")).toEqual(r("2026-01-05", "2026-01-11"));
  });
  it("honors firstDayOfWeek", () => {
    expect(periodContaining({ type: "weekly", firstDayOfWeek: 0 }, "2026-01-01")).toEqual(r("2025-12-28", "2026-01-03"));
    expect(periodContaining({ type: "weekly", firstDayOfWeek: 4 }, "2026-01-01")).toEqual(r("2026-01-01", "2026-01-07"));
  });
  it("rejects bad firstDayOfWeek", () => {
    expect(() => periodContaining({ type: "weekly", firstDayOfWeek: 7 }, "2026-01-01")).toThrow(RangeError);
  });
});

describe("biweekly", () => {
  const spec: PeriodSpec = { type: "biweekly", anchor: "2026-01-02" };
  it("steps 14 days from the anchor", () => {
    expect(generatePeriods(spec, "2026-01-02", 3)).toEqual([
      r("2026-01-02", "2026-01-15"),
      r("2026-01-16", "2026-01-29"),
      r("2026-01-30", "2026-02-12"),
    ]);
    expect(periodContaining(spec, "2026-01-20")).toEqual(r("2026-01-16", "2026-01-29"));
  });
  it("works for dates before the anchor", () => {
    expect(periodContaining(spec, "2025-12-30")).toEqual(r("2025-12-19", "2026-01-01"));
    expect(periodContaining(spec, "2026-01-01")).toEqual(r("2025-12-19", "2026-01-01"));
  });
});

describe("custom_range", () => {
  const spec: PeriodSpec = { type: "custom_range", start: "2026-06-01", end: "2026-06-14" };
  it("returns the single range", () => {
    expect(generatePeriods(spec, "2026-06-05", 5)).toEqual([r("2026-06-01", "2026-06-14")]);
    expect(generatePeriods(spec, "2026-06-05", 0)).toEqual([]);
  });
  it("rejects reversed ranges", () => {
    expect(() => periodContaining({ type: "custom_range", start: "2026-06-14", end: "2026-06-01" }, "2026-06-05")).toThrow();
  });
});

describe("generatePeriods invariants", () => {
  const specs: PeriodSpec[] = [
    { type: "monthly" },
    { type: "custom_day", day: 31 },
    { type: "custom_day", day: 29 },
    { type: "weekly", firstDayOfWeek: 6 },
    { type: "biweekly", anchor: "2024-02-29" },
  ];
  it.each(specs)("is gap-free, ordered and covers every date (%o)", (spec) => {
    const ps = generatePeriods(spec, "2027-12-20", 40);
    expect(ps).toHaveLength(40);
    for (let i = 1; i < ps.length; i++) expect(ps[i]!.start).toBe(addDays(ps[i - 1]!.end, 1));
    for (const p of ps) expect(p.end >= p.start).toBe(true);
    for (let d = ps[0]!.start; d <= "2028-03-31"; d = addDays(d, 1)) {
      const idx = periodIndexOf(ps, d);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(periodContaining(spec, d)).toEqual(ps[idx]);
    }
  });
  it("periodIndexOf returns -1 outside", () => {
    expect(periodIndexOf(generatePeriods({ type: "monthly" }, "2026-01-01", 1), "2026-02-01")).toBe(-1);
  });
  it("rejects negative count", () => {
    expect(() => generatePeriods({ type: "monthly" }, "2026-01-01", -1)).toThrow(RangeError);
  });
});
