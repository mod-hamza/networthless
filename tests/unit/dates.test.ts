import { describe, expect, it } from "vitest";
import { isValidTimezone, periodDates, periodRange, todayInTz } from "@/lib/dates";

describe("dates", () => {
  it("validates timezones", () => {
    expect(isValidTimezone("Asia/Dubai")).toBe(true);
    expect(isValidTimezone("Mars/Base")).toBe(false);
  });

  it("todayInTz uses the zone, not UTC", () => {
    const now = new Date("2026-03-31T22:30:00Z");
    expect(todayInTz("UTC", now)).toBe("2026-03-31");
    expect(todayInTz("Asia/Dubai", now)).toBe("2026-04-01"); // UTC+4
    expect(todayInTz("America/Los_Angeles", now)).toBe("2026-03-31");
  });

  it("month range in Dubai starts at local midnight", () => {
    const { start, end } = periodRange("month", "Asia/Dubai", { now: new Date("2026-03-31T22:30:00Z") });
    expect(start.toISOString()).toBe("2026-03-31T20:00:00.000Z"); // 2026-04-01 00:00 +04
    expect(end.toISOString()).toBe("2026-04-30T20:00:00.000Z");
  });

  it("week range respects first day of week", () => {
    const now = new Date("2026-04-15T12:00:00Z"); // Wednesday
    expect(periodDates("week", "UTC", { now, firstDayOfWeek: 1 })).toEqual({ from: "2026-04-13", to: "2026-04-19" });
    expect(periodDates("week", "UTC", { now, firstDayOfWeek: 0 })).toEqual({ from: "2026-04-12", to: "2026-04-18" });
    expect(periodDates("week", "UTC", { now, firstDayOfWeek: 6 })).toEqual({ from: "2026-04-11", to: "2026-04-17" });
  });

  it("offset moves by whole periods; month lengths vary", () => {
    const now = new Date("2026-03-15T12:00:00Z");
    expect(periodDates("month", "UTC", { now })).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    expect(periodDates("month", "UTC", { now, offset: -1 })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodDates("year", "UTC", { now })).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(periodDates("day", "UTC", { now, offset: 1 })).toEqual({ from: "2026-03-16", to: "2026-03-16" });
  });

  it("survives DST (New York spring forward)", () => {
    const { start, end } = periodRange("day", "America/New_York", { now: new Date("2026-03-08T15:00:00Z") });
    expect((end.getTime() - start.getTime()) / 3600000).toBe(23);
  });
});
