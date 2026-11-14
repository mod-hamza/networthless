import { describe, expect, it } from "vitest";
import { applyScenario, forecast, type ForecastInput } from "@/lib/engine";

const base: ForecastInput = {
  startDate: "2026-01-01",
  startBalances: { a: 100000n, b: 5000n },
  horizonDays: 5,
  scheduled: [
    { date: "2026-01-03", amount: -30000n, accountId: "a" },
    { date: "2026-01-04", amount: -80000n, accountId: "a" },
    { date: "2026-01-04", amount: 1000n, accountId: "b" },
  ],
  variableDailyMean: 1000n,
  variableDailyStd: 500n,
};

describe("forecast", () => {
  const r = forecast(base);

  it("produces one point per day starting at startDate", () => {
    expect(r.days.map((d) => d.date)).toEqual(["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]);
  });

  it("projects balance = start + scheduled - mean * t (hand-computed)", () => {
    // total start 105000. t=1: 104000; t=2: 103000; t=3: 105000-30000-3000 = 72000;
    // t=4: 105000-30000-80000+1000-4000 = -8000; t=5: -9000
    expect(r.days.map((d) => d.balance)).toEqual([104000n, 103000n, 72000n, -8000n, -9000n]);
  });

  it("tracks scheduled effects per account", () => {
    expect(r.days[2]!.byAccount).toEqual({ a: 70000n, b: 5000n });
    expect(r.days[3]!.byAccount).toEqual({ a: -10000n, b: 6000n });
  });

  it("widens the band by 1.28 * std * sqrt(t)", () => {
    // std 500: t=1 -> 640; t=3 -> 640*sqrt(3)=1108.5 -> 1109; t=4 -> 1280
    expect(r.days[0]!.low).toBe(104000n - 640n);
    expect(r.days[0]!.high).toBe(104000n + 640n);
    expect(r.days[2]!.low).toBe(72000n - 1109n);
    expect(r.days[3]!.high).toBe(-8000n + 1280n);
    for (let i = 1; i < r.days.length; i++) {
      const prev = r.days[i - 1]!;
      const cur = r.days[i]!;
      expect(cur.high - cur.low >= prev.high - prev.low).toBe(true);
    }
  });

  it("flags negative dates and pessimistic-negative dates", () => {
    expect(r.negativeDates).toEqual(["2026-01-04", "2026-01-05"]);
    expect(r.firstNegativeDate).toBe("2026-01-04");
    expect(r.days[3]!.negative).toBe(true);
    expect(r.days[2]!.negative).toBe(false);
    expect(r.lowNegativeDates).toEqual(["2026-01-04", "2026-01-05"]);
  });

  it("flags lowNegative before the expected balance goes negative", () => {
    const x = forecast({ ...base, startBalances: { a: 1000n }, scheduled: [], variableDailyMean: 0n, variableDailyStd: 1000n, horizonDays: 3 });
    // balance stays 1000; low = 1000 - 1.28*1000*sqrt(t): t=1 -> -280 => 1000-1280
    expect(x.negativeDates).toEqual([]);
    expect(x.firstNegativeDate).toBeNull();
    expect(x.days[0]!.lowNegative).toBe(true);
  });

  it("ignores scheduled items outside the horizon", () => {
    const x = forecast({
      ...base,
      scheduled: [
        { date: "2025-12-31", amount: -999n, accountId: "a" },
        { date: "2026-01-06", amount: -999n, accountId: "a" },
        { date: "2026-01-05", amount: 7n, accountId: "a" },
      ],
      variableDailyMean: 0n,
      variableDailyStd: 0n,
    });
    expect(x.days[4]!.balance).toBe(105007n);
    expect(x.days[3]!.balance).toBe(105000n);
  });

  it("applies same-day items together and on the day they occur", () => {
    const x = forecast({
      ...base,
      scheduled: [
        { date: "2026-01-01", amount: -1n, accountId: "a" },
        { date: "2026-01-01", amount: -2n, accountId: "b" },
      ],
      variableDailyMean: 0n,
      variableDailyStd: 0n,
      horizonDays: 1,
    });
    expect(x.days[0]!.balance).toBe(104997n);
  });

  it("with zero std the band collapses", () => {
    const x = forecast({ ...base, variableDailyStd: 0n });
    for (const d of x.days) {
      expect(d.low).toBe(d.balance);
      expect(d.high).toBe(d.balance);
    }
  });

  it("handles zero horizon, unknown accounts and month-end/leap dates", () => {
    expect(forecast({ ...base, horizonDays: 0 }).days).toEqual([]);
    const x = forecast({
      startDate: "2028-02-28",
      startBalances: {},
      horizonDays: 3,
      scheduled: [{ date: "2028-02-29", amount: 500n, accountId: "new" }],
      variableDailyMean: 0n,
      variableDailyStd: 0n,
    });
    expect(x.days.map((d) => d.date)).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(x.days.map((d) => d.balance)).toEqual([0n, 500n, 500n]);
  });

  it("does not mutate input and validates", () => {
    const copy = structuredClone(base);
    forecast(base);
    expect(base).toEqual(copy);
    expect(() => forecast({ ...base, horizonDays: -1 })).toThrow(RangeError);
    expect(() => forecast({ ...base, variableDailyStd: -1n })).toThrow(RangeError);
  });
});

describe("applyScenario", () => {
  const input: ForecastInput = {
    startDate: "2026-01-01",
    startBalances: { a: 500000n, sav: 0n },
    horizonDays: 60, // through 2026-03-01
    scheduled: [
      { date: "2026-01-05", amount: -120000n, accountId: "a", sourceId: "rent" },
      { date: "2026-02-05", amount: -120000n, accountId: "a", sourceId: "rent" },
      { date: "2026-01-25", amount: 300000n, accountId: "a", sourceId: "salary" },
      { date: "2026-01-26", amount: 10000n, accountId: "a", sourceId: "side" },
    ],
    variableDailyMean: 1000n,
    variableDailyStd: 200n,
    categoryDailyMean: { food: 600n, fun: 400n },
  };
  const total = (i: ForecastInput) => forecast(i).days.at(-1)!.balance;

  it("never mutates the baseline", () => {
    const copy = structuredClone(input);
    applyScenario(input, [
      { type: "category_pct", categoryId: "food", pctBps: -5000 },
      { type: "income_change", pctBps: 5000 },
      { type: "remove_recurring", sourceId: "rent" },
      { type: "one_off", date: "2026-01-10", amount: 1n, accountId: "a" },
    ]);
    expect(input).toEqual(copy);
  });

  it("with no adjustments is equivalent to baseline", () => {
    expect(forecast(applyScenario(input, []))).toEqual(forecast(input));
  });

  it("category by percent", () => {
    const s = applyScenario(input, [{ type: "category_pct", categoryId: "food", pctBps: -1000 }]);
    expect(s.categoryDailyMean).toEqual({ food: 540n, fun: 400n });
    expect(s.variableDailyMean).toBe(940n);
    expect(total(s) - total(input)).toBe(60n * 60n);
  });

  it("category by percent rounds half-even and ignores unknown categories", () => {
    const s = applyScenario(input, [
      { type: "category_pct", categoryId: "fun", pctBps: 1250 }, // 400 * 12.5% = 50
      { type: "category_pct", categoryId: "nope", pctBps: 5000 },
    ]);
    expect(s.categoryDailyMean!.fun).toBe(450n);
    expect(s.categoryDailyMean!.nope).toBe(0n);
    expect(s.variableDailyMean).toBe(1050n);
  });

  it("category by fixed delta, clamped at zero", () => {
    const up = applyScenario(input, [{ type: "category_fixed", categoryId: "fun", dailyDelta: 100n }]);
    expect(up.variableDailyMean).toBe(1100n);
    const down = applyScenario(input, [{ type: "category_fixed", categoryId: "fun", dailyDelta: -999n }]);
    expect(down.categoryDailyMean!.fun).toBe(0n);
    expect(down.variableDailyMean).toBe(600n);
  });

  it("adjustments apply in order", () => {
    const s = applyScenario(input, [
      { type: "category_pct", categoryId: "food", pctBps: -5000 }, // 600 -> 300
      { type: "category_fixed", categoryId: "food", dailyDelta: 50n }, // -> 350
    ]);
    expect(s.categoryDailyMean!.food).toBe(350n);
  });

  it("adds a recurring item within the horizon", () => {
    const s = applyScenario(input, [
      { type: "add_recurring", rule: { freq: "monthly", interval: 1, start: "2026-01-10" }, amount: -5000n, accountId: "a", sourceId: "gym" },
    ]);
    const gym = s.scheduled.filter((x) => x.sourceId === "gym");
    expect(gym.map((x) => x.date)).toEqual(["2026-01-10", "2026-02-10"]);
    expect(total(s) - total(input)).toBe(-10000n);
  });

  it("removes a recurring item, optionally only from a date", () => {
    const all = applyScenario(input, [{ type: "remove_recurring", sourceId: "rent" }]);
    expect(all.scheduled.some((x) => x.sourceId === "rent")).toBe(false);
    expect(total(all) - total(input)).toBe(240000n);
    const some = applyScenario(input, [{ type: "remove_recurring", sourceId: "rent", fromDate: "2026-02-01" }]);
    expect(some.scheduled.filter((x) => x.sourceId === "rent").map((x) => x.date)).toEqual(["2026-01-05"]);
  });

  it("adds a one-off", () => {
    const s = applyScenario(input, [{ type: "one_off", date: "2026-02-01", amount: -45000n, accountId: "a" }]);
    expect(total(s) - total(input)).toBe(-45000n);
  });

  it("changes income by percent, for all sources or one", () => {
    const allUp = applyScenario(input, [{ type: "income_change", pctBps: 1000 }]);
    expect(allUp.scheduled.find((x) => x.sourceId === "salary")!.amount).toBe(330000n);
    expect(allUp.scheduled.find((x) => x.sourceId === "side")!.amount).toBe(11000n);
    expect(allUp.scheduled.find((x) => x.sourceId === "rent")!.amount).toBe(-120000n); // outflows untouched
    const one = applyScenario(input, [{ type: "income_change", pctBps: -5000, sourceId: "salary" }]);
    expect(one.scheduled.find((x) => x.sourceId === "salary")!.amount).toBe(150000n);
    expect(one.scheduled.find((x) => x.sourceId === "side")!.amount).toBe(10000n);
  });

  it("extra debt payment: one-off and monthly", () => {
    const once = applyScenario(input, [{ type: "extra_debt_payment", accountId: "a", amount: 20000n, date: "2026-01-15" }]);
    expect(total(once) - total(input)).toBe(-20000n);
    const monthly = applyScenario(input, [{ type: "extra_debt_payment", accountId: "a", amount: 20000n, date: "2026-01-15", monthly: true }]);
    expect(monthly.scheduled.filter((x) => x.amount === -20000n).map((x) => x.date)).toEqual(["2026-01-15", "2026-02-15"]);
    expect(total(monthly) - total(input)).toBe(-40000n);
  });

  it("drops out-of-horizon one-off debt payments", () => {
    const s = applyScenario(input, [{ type: "extra_debt_payment", accountId: "a", amount: 20000n, date: "2027-01-15" }]);
    expect(s.scheduled).toHaveLength(input.scheduled.length);
  });

  it("savings contribution moves money between accounts without changing the total", () => {
    const s = applyScenario(input, [{ type: "savings_contribution", accountId: "a", toAccountId: "sav", amount: 30000n, date: "2026-01-20" }]);
    expect(total(s)).toBe(total(input));
    const last = forecast(s).days.at(-1)!;
    expect(last.byAccount.sav).toBe(30000n);
    expect(last.byAccount.a).toBe(forecast(input).days.at(-1)!.byAccount.a! - 30000n);
  });

  it("savings contribution without a destination is an outflow", () => {
    const s = applyScenario(input, [{ type: "savings_contribution", accountId: "a", amount: 30000n, date: "2026-01-20", monthly: true }]);
    expect(total(s) - total(input)).toBe(-60000n);
  });

  it("a scenario can flip the negative-date flags", () => {
    const tight: ForecastInput = { ...input, startBalances: { a: 130000n }, variableDailyMean: 0n, variableDailyStd: 0n, categoryDailyMean: {} };
    expect(forecast(tight).negativeDates.length).toBe(0);
    const worse = applyScenario(tight, [{ type: "one_off", date: "2026-01-02", amount: -100000n, accountId: "a" }]);
    expect(forecast(worse).firstNegativeDate).toBe("2026-01-05");
  });
});
