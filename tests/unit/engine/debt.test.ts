import { describe, expect, it } from "vitest";
import { divHalfEven, loanExtraPayment, monthlyInterest, simulatePayoff, type Debt } from "@/lib/engine";

describe("rounding", () => {
  it("divHalfEven rounds ties to even", () => {
    expect(divHalfEven(5n, 2n)).toBe(2n); // 2.5
    expect(divHalfEven(7n, 2n)).toBe(4n); // 3.5
    expect(divHalfEven(3n, 2n)).toBe(2n); // 1.5
    expect(divHalfEven(1n, 2n)).toBe(0n); // 0.5
    expect(divHalfEven(-5n, 2n)).toBe(-2n);
    expect(divHalfEven(-7n, 2n)).toBe(-4n);
    expect(divHalfEven(8n, 3n)).toBe(3n);
    expect(divHalfEven(7n, 3n)).toBe(2n);
  });
  it("rejects non-positive divisors", () => {
    expect(() => divHalfEven(1n, 0n)).toThrow(RangeError);
  });
  it("monthlyInterest = balance * apr / 12, half-even (12% => 1% per month)", () => {
    expect(monthlyInterest(100000n, 1200)).toBe(1000n);
    expect(monthlyInterest(150n, 1200)).toBe(2n); // 1.5 -> 2
    expect(monthlyInterest(250n, 1200)).toBe(2n); // 2.5 -> 2
    expect(monthlyInterest(350n, 1200)).toBe(4n); // 3.5 -> 4
    expect(monthlyInterest(149n, 1200)).toBe(1n);
    expect(monthlyInterest(151n, 1200)).toBe(2n);
    expect(monthlyInterest(1000n, 0)).toBe(0n);
    expect(monthlyInterest(0n, 2999)).toBe(0n);
  });
  it("rejects bad aprBps", () => {
    expect(() => monthlyInterest(1n, -1)).toThrow(RangeError);
    expect(() => monthlyInterest(1n, 1.5)).toThrow(RangeError);
  });
});

describe("simulatePayoff, single debt (hand-computed)", () => {
  // 1000.00 at 12% APR, 500.00/month:
  //  m1 interest 1000 -> 101000 - 50000 = 51000
  //  m2 interest  510 -> 51510 - 50000 =  1510
  //  m3 interest   15 (15.10) -> 1525, paid in full
  const debt: Debt = { id: "cc", balance: 100000n, aprBps: 1200, minPayment: 50000n };
  const res = simulatePayoff([debt], "avalanche", 0n);

  it("matches the hand-computed schedule", () => {
    expect(res.months).toBe(3);
    expect(res.debts[0]).toEqual({ id: "cc", payoffMonth: 3, totalInterest: 1525n, nonAmortizing: false });
    expect(res.totalInterest).toBe(1525n);
    expect(res.balances.cc).toEqual([100000n, 51000n, 1510n, 0n]);
    expect(res.totalBalances).toEqual([100000n, 51000n, 1510n, 0n]);
    expect(res.converged).toBe(true);
  });
  it("equals its baseline when there is no extra", () => {
    expect(res.monthsSaved).toBe(0);
    expect(res.interestSaved).toBe(0n);
  });
  it("extra payment shortens the plan against the baseline", () => {
    // +10000 extra: m1 101000-60000=41000; m2 41410 paid in full => 2 months, interest 1410
    const r = simulatePayoff([debt], "snowball", 10000n);
    expect(r.months).toBe(2);
    expect(r.totalInterest).toBe(1410n);
    expect(r.baseline.months).toBe(3);
    expect(r.monthsSaved).toBe(1);
    expect(r.interestSaved).toBe(115n);
    expect(r.debts[0]!.payoffMonth).toBe(2);
  });
});

describe("simulatePayoff, two 0% debts (hand-computed rollover)", () => {
  const A: Debt = { id: "A", balance: 1000n, aprBps: 0, minPayment: 100n };
  const B: Debt = { id: "B", balance: 500n, aprBps: 0, minPayment: 50n };
  // pool = 150 + 100 extra = 250/month. Snowball targets B (smaller):
  //  B: 350, 200, 50, paid in month 4; A then gets all 250 minus nothing freed => A done month 6.
  const r = simulatePayoff([A, B], "snowball", 100n);

  it("pays smallest first and rolls freed minimums forward", () => {
    expect(r.order).toEqual(["B", "A"]);
    expect(r.balances.B).toEqual([500n, 350n, 200n, 50n, 0n, 0n, 0n]);
    expect(r.balances.A).toEqual([1000n, 900n, 800n, 700n, 500n, 250n, 0n]);
    expect(r.debts.find((d) => d.id === "B")!.payoffMonth).toBe(4);
    expect(r.debts.find((d) => d.id === "A")!.payoffMonth).toBe(6);
    expect(r.months).toBe(6);
    expect(r.totalInterest).toBe(0n);
  });
  it("compares against minimums only", () => {
    expect(r.baseline.months).toBe(10); // both need 10 payments, no rollover
    expect(r.baseline.debts.find((d) => d.id === "B")!.payoffMonth).toBe(10);
    expect(r.monthsSaved).toBe(4);
    expect(r.interestSaved).toBe(0n);
  });
  it("total balance series is the sum of debts and decreasing", () => {
    for (let m = 0; m < r.totalBalances.length; m++) {
      expect(r.totalBalances[m]).toBe(r.balances.A![m]! + r.balances.B![m]!);
    }
    expect(r.totalBalances.at(-1)).toBe(0n);
  });
  it("a custom order overrides the strategy", () => {
    const c = simulatePayoff([A, B], { order: ["A", "B"] }, 100n);
    expect(c.order).toEqual(["A", "B"]);
    expect(c.balances.A![1]).toBe(800n); // 1000 - 100 min - 100 extra
    expect(c.balances.B![1]).toBe(450n);
  });
  it("appends debts missing from a partial custom order", () => {
    expect(simulatePayoff([A, B], { order: ["B"] }).order).toEqual(["B", "A"]);
    expect(simulatePayoff([A, B], { order: ["A"] }).order).toEqual(["A", "B"]);
  });
  it("rejects unknown ids in custom order", () => {
    expect(() => simulatePayoff([A, B], { order: ["nope"] })).toThrow(/Unknown debt/);
  });
});

describe("snowball vs avalanche ordering", () => {
  const low: Debt = { id: "low", balance: 1000n, aprBps: 0, minPayment: 50n };
  const high: Debt = { id: "high", balance: 2000n, aprBps: 2400, minPayment: 100n };
  it("snowball = ascending balance, avalanche = descending APR", () => {
    expect(simulatePayoff([high, low], "snowball", 200n).order).toEqual(["low", "high"]);
    expect(simulatePayoff([high, low], "avalanche", 200n).order).toEqual(["high", "low"]);
  });
  it("sends the extra to the first priority debt (hand-computed month 1)", () => {
    // high interest 2000*2400/120000 = 40 => 2040; mins: high 100, low 50; extra 200.
    const av = simulatePayoff([low, high], "avalanche", 200n);
    expect(av.balances.high![1]).toBe(1740n);
    expect(av.balances.low![1]).toBe(950n);
    const sn = simulatePayoff([low, high], "snowball", 200n);
    expect(sn.balances.low![1]).toBe(750n);
    expect(sn.balances.high![1]).toBe(1940n);
  });
  it("avalanche never pays more interest than snowball here", () => {
    const av = simulatePayoff([low, high], "avalanche", 200n);
    const sn = simulatePayoff([low, high], "snowball", 200n);
    expect(av.totalInterest <= sn.totalInterest).toBe(true);
    expect(av.converged && sn.converged).toBe(true);
  });
  it("breaks ties deterministically by input order", () => {
    const x: Debt = { id: "x", balance: 100n, aprBps: 500, minPayment: 10n };
    const y: Debt = { id: "y", balance: 100n, aprBps: 500, minPayment: 10n };
    expect(simulatePayoff([y, x], "snowball").order).toEqual(["y", "x"]);
    expect(simulatePayoff([x, y], "avalanche").order).toEqual(["x", "y"]);
  });
  it("total interest equals the sum of per-debt interest", () => {
    const r = simulatePayoff([low, high], "avalanche", 200n);
    expect(r.debts.reduce((s, d) => s + d.totalInterest, 0n)).toBe(r.totalInterest);
  });
});

describe("simulatePayoff, edge cases", () => {
  it("flags non-amortizing debts and does not converge on minimums", () => {
    const d: Debt = { id: "bad", balance: 100000n, aprBps: 1200, minPayment: 1000n }; // payment == interest
    const r = simulatePayoff([d], "avalanche");
    expect(r.debts[0]!.nonAmortizing).toBe(true);
    expect(r.converged).toBe(false);
    expect(r.months).toBeNull();
    expect(r.debts[0]!.payoffMonth).toBeNull();
    expect(r.monthsSaved).toBeNull();
    expect(r.interestSaved).toBeNull();
  });
  it("lets extra money rescue a non-amortizing debt", () => {
    const d: Debt = { id: "bad", balance: 100000n, aprBps: 1200, minPayment: 1000n };
    const r = simulatePayoff([d], "avalanche", 50000n);
    expect(r.converged).toBe(true);
    expect(r.debts[0]!.nonAmortizing).toBe(true);
    expect(r.debts[0]!.payoffMonth).toBe(2); // 101000 - 51000 = 50000; +500 interest <= 51000
    expect(r.baseline.converged).toBe(false);
    expect(r.monthsSaved).toBeNull();
  });
  it("handles zero balances and no debts", () => {
    const r = simulatePayoff([{ id: "z", balance: 0n, aprBps: 1999, minPayment: 25n }], "snowball");
    expect(r.debts[0]!.payoffMonth).toBe(0);
    expect(r.months).toBe(0);
    expect(r.balances.z).toEqual([0n]);
    const empty = simulatePayoff([], "snowball", 100n);
    expect(empty.months).toBe(0);
    expect(empty.totalBalances).toEqual([0n]);
  });
  it("never overpays the last payment", () => {
    const r = simulatePayoff([{ id: "a", balance: 101n, aprBps: 0, minPayment: 100n }], "snowball");
    expect(r.balances.a).toEqual([101n, 1n, 0n]);
  });
  it("validates input", () => {
    const d: Debt = { id: "a", balance: 1n, aprBps: 0, minPayment: 1n };
    expect(() => simulatePayoff([d, d], "snowball")).toThrow(/Duplicate/);
    expect(() => simulatePayoff([{ ...d, balance: -1n }], "snowball")).toThrow(RangeError);
    expect(() => simulatePayoff([d], "snowball", -1n)).toThrow(RangeError);
  });
  it("does not mutate input", () => {
    const debts: Debt[] = [{ id: "a", balance: 500n, aprBps: 1000, minPayment: 50n }];
    const copy = structuredClone(debts);
    simulatePayoff(debts, "avalanche", 20n);
    expect(debts).toEqual(copy);
  });
});

describe("loanExtraPayment", () => {
  const loan = { balance: 100000n, aprBps: 1200, payment: 50000n };
  it("baseline matches the hand-computed schedule", () => {
    const r = loanExtraPayment(loan);
    expect(r.baselineMonths).toBe(3);
    expect(r.baselineInterest).toBe(1525n);
    expect(r.monthsSaved).toBe(0);
    expect(r.interestSaved).toBe(0n);
    expect(r.newPayoffMonth).toBe(3);
  });
  it("recurring extra", () => {
    const r = loanExtraPayment({ ...loan, extraMonthly: 10000n });
    expect(r.newPayoffMonth).toBe(2);
    expect(r.newInterest).toBe(1410n);
    expect(r.monthsSaved).toBe(1);
    expect(r.interestSaved).toBe(115n);
  });
  it("one-off extra in a given month", () => {
    // m1: 101000 - 100000 = 1000; m2: +10 => 1010 paid in full
    const r = loanExtraPayment({ ...loan, extraOneOff: { month: 1, amount: 50000n } });
    expect(r.newPayoffMonth).toBe(2);
    expect(r.newInterest).toBe(1010n);
    expect(r.monthsSaved).toBe(1);
    expect(r.interestSaved).toBe(515n);
  });
  it("a one-off after payoff changes nothing", () => {
    const r = loanExtraPayment({ ...loan, extraOneOff: { month: 10, amount: 999n } });
    expect(r.monthsSaved).toBe(0);
    expect(r.interestSaved).toBe(0n);
  });
  it("combines recurring and one-off", () => {
    const r = loanExtraPayment({ ...loan, extraMonthly: 10000n, extraOneOff: { month: 1, amount: 40000n } });
    // m1: 101000 - 100000 = 1000; m2: 1010 paid
    expect(r.newPayoffMonth).toBe(2);
    expect(r.newInterest).toBe(1010n);
  });
  it("0% loans are exact", () => {
    const r = loanExtraPayment({ balance: 1200n, aprBps: 0, payment: 100n, extraMonthly: 100n });
    expect(r.baselineMonths).toBe(12);
    expect(r.newPayoffMonth).toBe(6);
    expect(r.monthsSaved).toBe(6);
    expect(r.interestSaved).toBe(0n);
  });
  it("guards non-amortizing loans", () => {
    const equal = loanExtraPayment({ balance: 100000n, aprBps: 1200, payment: 1000n });
    expect(equal.nonAmortizing).toBe(true);
    expect(equal.baselineMonths).toBeNull();
    expect(equal.baselineInterest).toBeNull();
    expect(equal.newPayoffMonth).toBeNull();
    expect(equal.monthsSaved).toBeNull();
    expect(loanExtraPayment({ balance: 100000n, aprBps: 1200, payment: 500n }).nonAmortizing).toBe(true);
    expect(loanExtraPayment({ balance: 100000n, aprBps: 1200, payment: 1001n }).nonAmortizing).toBe(false);
  });
  it("extra can rescue a non-amortizing loan but savings stay null", () => {
    const r = loanExtraPayment({ balance: 100000n, aprBps: 1200, payment: 1000n, extraMonthly: 50000n });
    expect(r.nonAmortizing).toBe(true);
    expect(r.newPayoffMonth).toBe(2);
    expect(r.monthsSaved).toBeNull();
    expect(r.interestSaved).toBeNull();
  });
  it("zero balance is already paid", () => {
    const r = loanExtraPayment({ balance: 0n, aprBps: 1200, payment: 0n });
    expect(r.nonAmortizing).toBe(false);
    expect(r.baselineMonths).toBe(0);
    expect(r.newPayoffMonth).toBe(0);
  });
  it("validates input", () => {
    expect(() => loanExtraPayment({ ...loan, extraMonthly: -1n })).toThrow(RangeError);
    expect(() => loanExtraPayment({ ...loan, extraOneOff: { month: 0, amount: 1n } })).toThrow(RangeError);
    expect(() => loanExtraPayment({ ...loan, balance: -1n })).toThrow(RangeError);
  });
});
