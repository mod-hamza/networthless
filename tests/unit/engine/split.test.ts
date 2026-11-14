import { describe, expect, it } from "vitest";
import { contactBalances, ownerShare, splitExpense, type SplitParticipant, type SplitShare } from "@/lib/engine";

const ids = (n: number): SplitParticipant[] => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));
const amounts = (s: SplitShare[]) => s.map((x) => x.amount);
const sum = (s: SplitShare[]) => s.reduce((t, x) => t + x.amount, 0n);

describe("splitExpense equal", () => {
  it("gives remainder cents to the first participants", () => {
    expect(amounts(splitExpense(100n, "equal", ids(3)))).toEqual([34n, 33n, 33n]);
    expect(amounts(splitExpense(101n, "equal", ids(3)))).toEqual([34n, 34n, 33n]);
    expect(amounts(splitExpense(100n, "equal", ids(4)))).toEqual([25n, 25n, 25n, 25n]);
    expect(amounts(splitExpense(1n, "equal", ids(3)))).toEqual([1n, 0n, 0n]);
    expect(amounts(splitExpense(0n, "equal", ids(2)))).toEqual([0n, 0n]);
  });
  it("is deterministic and keeps participant ids and order", () => {
    const a = splitExpense(1000n, "equal", [{ id: "x" }, { id: "y" }, { id: "z" }]);
    expect(a.map((s) => s.id)).toEqual(["x", "y", "z"]);
    expect(splitExpense(1000n, "equal", [{ id: "x" }, { id: "y" }, { id: "z" }])).toEqual(a);
  });
  it("splits negative totals (refunds) by magnitude and keeps the sum", () => {
    const s = splitExpense(-100n, "equal", ids(3));
    expect(amounts(s)).toEqual([-34n, -33n, -33n]);
    expect(sum(s)).toBe(-100n);
  });
  it("a single participant takes everything", () => {
    expect(amounts(splitExpense(12345n, "equal", ids(1)))).toEqual([12345n]);
  });
});

describe("splitExpense exact", () => {
  it("passes through amounts that sum to the total", () => {
    expect(amounts(splitExpense(100n, "exact", [{ id: "a", amount: 70n }, { id: "b", amount: 30n }]))).toEqual([70n, 30n]);
  });
  it("rejects a wrong sum or missing amount", () => {
    expect(() => splitExpense(100n, "exact", [{ id: "a", amount: 70n }, { id: "b", amount: 20n }])).toThrow(/sum/);
    expect(() => splitExpense(100n, "exact", [{ id: "a", amount: 100n }, { id: "b" }])).toThrow(/Missing/);
  });
});

describe("splitExpense percent", () => {
  it("distributes remainder by largest fractional part", () => {
    const s = splitExpense(100n, "percent", [
      { id: "a", percentBps: 3333 }, { id: "b", percentBps: 3333 }, { id: "c", percentBps: 3334 },
    ]);
    expect(amounts(s)).toEqual([33n, 33n, 34n]);
  });
  it("breaks exact ties by participant order", () => {
    expect(amounts(splitExpense(101n, "percent", [{ id: "a", percentBps: 5000 }, { id: "b", percentBps: 5000 }]))).toEqual([51n, 50n]);
  });
  it("handles uneven splits", () => {
    expect(amounts(splitExpense(1000n, "percent", [{ id: "a", percentBps: 2500 }, { id: "b", percentBps: 7500 }]))).toEqual([250n, 750n]);
  });
  it("requires percentages to sum to 100%", () => {
    expect(() => splitExpense(100n, "percent", [{ id: "a", percentBps: 5000 }, { id: "b", percentBps: 4000 }])).toThrow(/100%/);
    expect(() => splitExpense(100n, "percent", [{ id: "a", percentBps: -1 }, { id: "b", percentBps: 10001 }])).toThrow(RangeError);
  });
});

describe("splitExpense shares", () => {
  it("weights by shares", () => {
    expect(amounts(splitExpense(100n, "shares", [{ id: "a", shares: 1 }, { id: "b", shares: 2 }]))).toEqual([33n, 67n]);
    expect(amounts(splitExpense(90n, "shares", [{ id: "a", shares: 1 }, { id: "b", shares: 2 }]))).toEqual([30n, 60n]);
  });
  it("gives zero-share participants nothing", () => {
    expect(amounts(splitExpense(10n, "shares", [{ id: "a", shares: 0 }, { id: "b", shares: 3 }]))).toEqual([0n, 10n]);
  });
  it("rejects invalid shares", () => {
    expect(() => splitExpense(10n, "shares", [{ id: "a", shares: 0 }, { id: "b", shares: 0 }])).toThrow(RangeError);
    expect(() => splitExpense(10n, "shares", [{ id: "a", shares: 1.5 }])).toThrow(RangeError);
    expect(() => splitExpense(10n, "shares", [{ id: "a" }])).toThrow(RangeError);
  });
});

describe("splitExpense validation and invariants", () => {
  it("rejects empty and duplicate participants", () => {
    expect(() => splitExpense(10n, "equal", [])).toThrow(RangeError);
    expect(() => splitExpense(10n, "equal", [{ id: "a" }, { id: "a" }])).toThrow(/Duplicate/);
  });
  it("always sums exactly to the total (pseudo-random sweep)", () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 300; i++) {
      const n = 1 + rnd(7);
      const total = BigInt(rnd(1_000_000)) * (rnd(2) ? 1n : -1n);
      expect(sum(splitExpense(total, "equal", ids(n)))).toBe(total);
      const shares = ids(n).map((p) => ({ ...p, shares: 1 + rnd(9) }));
      const sh = splitExpense(total, "shares", shares);
      expect(sum(sh)).toBe(total);
      const cuts = Array.from({ length: n - 1 }, () => rnd(10001)).sort((a, b) => a - b);
      const bps = [...cuts, 10000].map((c, j) => c - (j ? cuts[j - 1]! : 0));
      const pc = splitExpense(total, "percent", ids(n).map((p, j) => ({ ...p, percentBps: bps[j]! })));
      expect(sum(pc)).toBe(total);
      // no one is more than 1 minor unit off their exact fraction
      const W = BigInt(shares.reduce((s, x) => s + x.shares, 0));
      sh.forEach((x, j) => {
        const exact = (total * BigInt(shares[j]!.shares)) / W;
        const diff = x.amount - exact;
        expect(diff >= -1n && diff <= 1n).toBe(true);
      });
    }
  });
  it("handles huge totals", () => {
    const total = 10n ** 18n + 1n;
    expect(sum(splitExpense(total, "equal", ids(7)))).toBe(total);
  });
});

describe("contactBalances", () => {
  const eq = (payerId: string, currency: string, total: bigint, who: string[]) => ({
    payerId,
    currency,
    shares: splitExpense(total, "equal", who.map((id) => ({ id }))),
  });

  it("tracks receivables and payables per contact per currency, never netting currencies", () => {
    const bal = contactBalances("me", [
      eq("me", "USD", 90n, ["me", "bob", "cat"]), // bob +30, cat +30
      eq("bob", "USD", 60n, ["me", "bob"]), // me owes bob 30
      eq("bob", "EUR", 40n, ["me", "bob"]), // me owes bob 20 EUR
      eq("me", "USD", 50n, ["me", "bob"]), // bob +25
    ]);
    expect(bal).toEqual([
      { contactId: "bob", currency: "EUR", balance: -20n },
      { contactId: "bob", currency: "USD", balance: 25n },
      { contactId: "cat", currency: "USD", balance: 30n },
    ]);
  });

  it("applies settlements and drops zero balances", () => {
    const bal = contactBalances(
      "me",
      [eq("me", "USD", 90n, ["me", "bob", "cat"]), eq("bob", "EUR", 40n, ["me", "bob"])],
      [
        { contactId: "cat", currency: "USD", amount: 10n }, // cat paid me 10
        { contactId: "bob", currency: "USD", amount: 30n }, // bob paid me 30 (settles fully)
        { contactId: "bob", currency: "EUR", amount: -20n }, // I paid bob 20 EUR (settles fully)
      ],
    );
    expect(bal).toEqual([{ contactId: "cat", currency: "USD", balance: 20n }]);
  });

  it("an over-settlement flips the sign", () => {
    const bal = contactBalances("me", [eq("me", "USD", 20n, ["me", "bob"])], [{ contactId: "bob", currency: "USD", amount: 15n }]);
    expect(bal).toEqual([{ contactId: "bob", currency: "USD", balance: -5n }]);
  });

  it("ignores debts between two other people and expenses the owner is not in", () => {
    expect(contactBalances("me", [eq("bob", "USD", 60n, ["bob", "cat"])])).toEqual([]);
  });

  it("the payer's own share is not a debt, and an owner not in a paid-by-owner split owes nothing", () => {
    const bal = contactBalances("me", [eq("me", "USD", 100n, ["bob"])]);
    expect(bal).toEqual([{ contactId: "bob", currency: "USD", balance: 100n }]);
  });

  it("returns nothing for no data", () => {
    expect(contactBalances("me", [])).toEqual([]);
  });
});

describe("ownerShare", () => {
  it("is the owner's slice or zero", () => {
    const s = splitExpense(100n, "equal", [{ id: "me" }, { id: "bob" }, { id: "cat" }]);
    expect(ownerShare("me", s)).toBe(34n);
    expect(ownerShare("zed", s)).toBe(0n);
  });
});
