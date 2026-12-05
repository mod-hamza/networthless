import { describe, expect, it } from "vitest";
import { computeAllocation, expectedOccurrences, assignIncomeSource } from "@/lib/rules/income";
import { featuresFor, normalizeToken, scoreLearned } from "@/lib/rules/learn";
import { conditionsSchema, evaluate, matchConditions, safeRegex, type TxFacts } from "@/lib/rules/match";

const facts = (o: Partial<TxFacts> = {}): TxFacts => ({
  payee: "Whole Foods",
  rawPayee: "WHOLEFDS MKT #123 NYC",
  amount: -4599n,
  accountId: "11111111-1111-4111-8111-111111111111",
  currency: "USD",
  date: "2026-03-14", // Saturday
  tags: ["groceries", "Weekly"],
  ...o,
});

const all = (...conditions: unknown[]) => ({ all: conditions });
const any = (...conditions: unknown[]) => ({ any: conditions });
const c = (field: string, op: string, value: unknown) => ({ field, op, value });

describe("matcher conditions", () => {
  it("payee contains is case-insensitive", () => {
    expect(matchConditions(all(c("payee", "contains", "whole")), facts())).toBe(true);
    expect(matchConditions(all(c("payee", "contains", "target")), facts())).toBe(false);
  });
  it("payee equals needs the full string", () => {
    expect(matchConditions(all(c("payee", "equals", "whole foods")), facts())).toBe(true);
    expect(matchConditions(all(c("payee", "equals", "whole")), facts())).toBe(false);
  });
  it("raw_payee regex", () => {
    expect(matchConditions(all(c("raw_payee", "regex", "^WHOLEFDS\\s+MKT")), facts())).toBe(true);
    expect(matchConditions(all(c("raw_payee", "regex", "^TARGET")), facts())).toBe(false);
  });
  it("missing payee never matches", () => {
    expect(matchConditions(all(c("payee", "contains", "x")), facts({ payee: null }))).toBe(false);
  });
  it("amount compares magnitude, between is inclusive", () => {
    expect(matchConditions(all(c("amount", "between", [4000, 5000])), facts())).toBe(true);
    expect(matchConditions(all(c("amount", "between", [4599, 4599])), facts())).toBe(true);
    expect(matchConditions(all(c("amount", "between", [5000, 4000])), facts())).toBe(true);
    expect(matchConditions(all(c("amount", "between", [10, 20])), facts())).toBe(false);
  });
  it("amount gt / lt / equals accept strings", () => {
    expect(matchConditions(all(c("amount", "gt", "4000")), facts())).toBe(true);
    expect(matchConditions(all(c("amount", "lt", "4000")), facts())).toBe(false);
    expect(matchConditions(all(c("amount", "equals", 4599)), facts())).toBe(true);
  });
  it("account and currency", () => {
    expect(matchConditions(all(c("account", "equals", facts().accountId)), facts())).toBe(true);
    expect(matchConditions(all(c("currency", "in", ["EUR", "usd"])), facts())).toBe(true);
    expect(matchConditions(all(c("currency", "equals", "EUR")), facts())).toBe(false);
  });
  it("weekday accepts number and name", () => {
    expect(matchConditions(all(c("weekday", "equals", 6)), facts())).toBe(true);
    expect(matchConditions(all(c("weekday", "in", ["mon", "Saturday"])), facts())).toBe(true);
    expect(matchConditions(all(c("weekday", "equals", 1)), facts())).toBe(false);
  });
  it("day_of_month", () => {
    expect(matchConditions(all(c("day_of_month", "equals", 14)), facts())).toBe(true);
    expect(matchConditions(all(c("day_of_month", "between", [1, 10])), facts())).toBe(false);
    expect(matchConditions(all(c("day_of_month", "gt", 10)), facts())).toBe(true);
  });
  it("tag matches any tag", () => {
    expect(matchConditions(all(c("tag", "equals", "weekly")), facts())).toBe(true);
    expect(matchConditions(all(c("tag", "contains", "grocer")), facts())).toBe(true);
    expect(matchConditions(all(c("tag", "equals", "nope")), facts({ tags: [] }))).toBe(false);
  });
  it("all needs every condition, any needs one", () => {
    expect(matchConditions(all(c("payee", "contains", "whole"), c("amount", "gt", 99999)), facts())).toBe(false);
    expect(matchConditions(any(c("payee", "contains", "nothing"), c("currency", "equals", "USD")), facts())).toBe(true);
  });
});

describe("schema validation", () => {
  it("rejects bad operator for field", () => {
    expect(conditionsSchema.safeParse(all(c("currency", "regex", "U"))).success).toBe(false);
    expect(conditionsSchema.safeParse(all(c("payee", "gt", "5"))).success).toBe(false);
  });
  it("rejects malformed values", () => {
    expect(conditionsSchema.safeParse(all(c("amount", "between", [1]))).success).toBe(false);
    expect(conditionsSchema.safeParse(all(c("day_of_month", "equals", 40))).success).toBe(false);
    expect(conditionsSchema.safeParse(all(c("weekday", "equals", "funday"))).success).toBe(false);
    expect(conditionsSchema.safeParse(all(c("payee", "in", "a"))).success).toBe(false);
    expect(conditionsSchema.safeParse({ all: [] }).success).toBe(false);
  });
  it("rejects both all and any", () => {
    expect(conditionsSchema.safeParse({ all: [c("payee", "contains", "a")], any: [c("payee", "contains", "b")] }).success).toBe(false);
  });
  it("accepts a valid rule", () => {
    expect(conditionsSchema.safeParse(all(c("payee", "contains", "a"), c("amount", "between", [1, 2]))).success).toBe(true);
  });
});

describe("regex guard", () => {
  it("rejects invalid pattern", () => {
    expect(safeRegex("(")).toBeNull();
    expect(conditionsSchema.safeParse(all(c("payee", "regex", "("))).success).toBe(false);
  });
  it("rejects pattern over 200 chars", () => {
    expect(safeRegex("a".repeat(201))).toBeNull();
    expect(safeRegex("a".repeat(200))).not.toBeNull();
  });
  it("rejects catastrophic backtracking patterns", () => {
    for (const bomb of ["(a+)+$", "(a*)*b", "(a|aa)+$", "([a-z]+)*$"]) {
      expect(safeRegex(bomb), bomb).toBeNull();
    }
  });
  it("a stored bomb never matches and returns fast", () => {
    const start = Date.now();
    const stored = all(c("raw_payee", "regex", "(a+)+$"));
    expect(matchConditions(stored, facts({ rawPayee: "a".repeat(5000) + "!" }))).toBe(false);
    expect(Date.now() - start).toBeLessThan(500);
  });
  it("long input is truncated before regex", () => {
    const rule = all(c("raw_payee", "regex", "needle$"));
    expect(matchConditions(rule, facts({ rawPayee: "x".repeat(1000) + "needle" }))).toBe(false);
    expect(matchConditions(rule, facts({ rawPayee: "needle" }))).toBe(true);
  });
});

describe("evaluate", () => {
  const act = (cat: string) => [{ type: "set_category", value: cat }];
  const CAT1 = "22222222-2222-4222-8222-222222222222";
  const CAT2 = "33333333-3333-4333-8333-333333333333";
  it("first match wins", () => {
    const rules = [
      { id: "r1", conditions: all(c("payee", "contains", "nothing")), actions: act(CAT1) },
      { id: "r2", conditions: all(c("payee", "contains", "whole")), actions: act(CAT2) },
      { id: "r3", conditions: all(c("payee", "contains", "whole")), actions: act(CAT1) },
    ];
    expect(evaluate(rules, facts())?.ruleId).toBe("r2");
  });
  it("skips disabled and invalid rules", () => {
    const rules = [
      { id: "off", enabled: false, conditions: all(c("payee", "contains", "whole")), actions: act(CAT1) },
      { id: "bad", conditions: { nope: true }, actions: act(CAT1) },
      { id: "badaction", conditions: all(c("payee", "contains", "whole")), actions: [{ type: "explode", value: 1 }] },
      { id: "ok", conditions: all(c("payee", "contains", "whole")), actions: act(CAT2) },
    ];
    const hit = evaluate(rules, facts());
    expect(hit?.ruleId).toBe("ok");
    expect(hit?.actions).toEqual([{ type: "set_category", value: CAT2 }]);
  });
  it("returns null when nothing matches", () => {
    expect(evaluate([], facts())).toBeNull();
  });
});

describe("learning math", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const row = (feature: string, categoryId: string, count: number, daysAgo = 0) => ({
    feature,
    categoryId,
    count,
    lastCorrectedAt: new Date(now.getTime() - daysAgo * 86_400_000),
  });
  it("normalizes tokens", () => {
    expect(normalizeToken("POS DEBIT WHOLEFDS MKT #123 NYC")).toBe("wholefds mkt");
    expect(normalizeToken("1234 56")).toBeNull();
    expect(featuresFor({ payeeId: "p1", rawPayee: "STARBUCKS 4412" })).toEqual(["payee:p1", "tok:starbucks"]);
  });
  it("confidence grows with count and decays with age", () => {
    const one = scoreLearned([row("payee:p", "a", 1)], now)!.confidence;
    const three = scoreLearned([row("payee:p", "a", 3)], now)!.confidence;
    const old = scoreLearned([row("payee:p", "a", 3, 365)], now)!.confidence;
    expect(three).toBeGreaterThan(0.8);
    expect(one).toBeLessThan(0.8);
    expect(old).toBeLessThan(three);
  });
  it("competing categories lower confidence", () => {
    const r = scoreLearned([row("payee:p", "a", 3), row("payee:p", "b", 3)], now)!;
    expect(r.confidence).toBeLessThan(0.6);
  });
});

describe("allocation math", () => {
  it("fixed first, then percent of the remainder, rest unassigned", () => {
    const r = computeAllocation(100000n, [{ fixedAmount: "20000" }, { percent: "50" }, { percent: "25" }]);
    expect(r.amounts).toEqual([20000n, 40000n, 20000n]);
    expect(r.unassigned).toBe(20000n);
  });
  it("caps fixed by what is left", () => {
    const r = computeAllocation(1000n, [{ fixedAmount: "800" }, { fixedAmount: "800" }]);
    expect(r.amounts).toEqual([800n, 200n]);
    expect(r.capped).toEqual([false, true]);
    expect(r.unassigned).toBe(0n);
  });
  it("skipped targets give nothing", () => {
    const r = computeAllocation(1000n, [{ fixedAmount: "500", skip: true }, { percent: "100" }]);
    expect(r.amounts).toEqual([0n, 1000n]);
  });
});

describe("income schedule", () => {
  const base = { dayOfMonth: 15, anchor: "2026-01-10" };
  it("monthly counts one per month", () => {
    expect(expectedOccurrences({ frequency: "monthly", intervalCount: 1, ...base }, "2026-03-01", "2026-05-31")).toBe(3);
    expect(expectedOccurrences({ frequency: "monthly", intervalCount: 1, ...base }, "2026-03-16", "2026-04-14")).toBe(0);
  });
  it("biweekly counts from the anchor", () => {
    expect(expectedOccurrences({ frequency: "weekly", intervalCount: 2, dayOfMonth: null, anchor: "2026-01-02" }, "2026-01-01", "2026-01-31")).toBe(3);
  });
  it("assigns by name before account", () => {
    const sources = [
      { id: "a", name: "Acme Payroll", accountId: "acc" },
      { id: "b", name: "Side gig", accountId: "acc" },
    ];
    expect(assignIncomeSource(sources, { payee: "Side gig LLC", rawPayee: null, accountId: "acc" })?.id).toBe("b");
    expect(assignIncomeSource(sources, { payee: "Mystery", rawPayee: null, accountId: "acc" })?.id).toBe("a");
    expect(assignIncomeSource(sources, { payee: "Mystery", rawPayee: null, accountId: "zzz" })).toBeNull();
  });
});
