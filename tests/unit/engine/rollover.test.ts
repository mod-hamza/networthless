import { describe, expect, it } from "vitest";
import { carryOut, computeBudget, unassigned, type BudgetInput } from "@/lib/engine";

const periods = [
  { start: "2026-01-01", end: "2026-01-31" },
  { start: "2026-02-01", end: "2026-02-28" },
  { start: "2026-03-01", end: "2026-03-31" },
];
const categories: BudgetInput["categories"] = [
  { id: "a", rolloverMode: "reset" },
  { id: "b", rolloverMode: "carry_surplus" },
  { id: "c", rolloverMode: "carry_both" },
];
const allocations = periods.flatMap((_, periodIndex) =>
  categories.map((c) => ({ categoryId: c.id, periodIndex, amount: 100n })),
);
function base(spent: BudgetInput["spent"], moves: BudgetInput["moves"] = []): BudgetInput {
  return { periods, categories, allocations, moves, spent };
}
const spendAll = (periodIndex: number, amount: bigint) =>
  categories.map((c) => ({ categoryId: c.id, periodIndex, amount }));

describe("carryOut", () => {
  it("applies each mode", () => {
    expect(carryOut("reset", 40n)).toBe(0n);
    expect(carryOut("reset", -40n)).toBe(0n);
    expect(carryOut("carry_surplus", 40n)).toBe(40n);
    expect(carryOut("carry_surplus", -40n)).toBe(0n);
    expect(carryOut("carry_both", 40n)).toBe(40n);
    expect(carryOut("carry_both", -40n)).toBe(-40n);
  });
});

describe("computeBudget", () => {
  const spent = [...spendAll(0, 60n), ...spendAll(1, 150n)];

  it("computes the first period with no carry", () => {
    const r = computeBudget(base(spent));
    for (const id of ["a", "b", "c"]) {
      expect(r[0]!.categories[id]).toEqual({
        allocated: 100n, carriedIn: 0n, movesIn: 0n, movesOut: 0n, spent: 60n, available: 40n,
      });
    }
    expect(r[0]!.start).toBe("2026-01-01");
  });

  it("chains across all three modes over three periods", () => {
    const r = computeBudget(base(spent));
    // reset: never carries
    expect(r.map((p) => p.categories.a!.available)).toEqual([40n, -50n, 100n]);
    expect(r.map((p) => p.categories.a!.carriedIn)).toEqual([0n, 0n, 0n]);
    // carry_surplus: +40 carried, then overspend (-10) is dropped
    expect(r.map((p) => p.categories.b!.carriedIn)).toEqual([0n, 40n, 0n]);
    expect(r.map((p) => p.categories.b!.available)).toEqual([40n, -10n, 100n]);
    // carry_both: deficit follows into period 3
    expect(r.map((p) => p.categories.c!.carriedIn)).toEqual([0n, 40n, -10n]);
    expect(r.map((p) => p.categories.c!.available)).toEqual([40n, -10n, 90n]);
  });

  it("recomputes forward when a past period's spend is backdated", () => {
    const before = computeBudget(base(spent));
    const edited = computeBudget(
      base(spent.map((s) => (s.categoryId === "c" && s.periodIndex === 0 ? { ...s, amount: 100n } : s))),
    );
    expect(edited[0]!.categories.c!.available).toBe(0n);
    expect(edited[1]!.categories.c!.available).toBe(-50n);
    expect(edited[2]!.categories.c!.available).toBe(50n);
    // untouched categories identical
    expect(edited.map((p) => p.categories.a)).toEqual(before.map((p) => p.categories.a));
    expect(edited.map((p) => p.categories.b)).toEqual(before.map((p) => p.categories.b));
  });

  it("adds extra spend in period 0 for carry_surplus and flips the carry to zero", () => {
    const r = computeBudget(base([...spent, { categoryId: "b", periodIndex: 0, amount: 50n }]));
    expect(r[0]!.categories.b!.available).toBe(-10n);
    expect(r[1]!.categories.b!.carriedIn).toBe(0n);
    expect(r[1]!.categories.b!.available).toBe(-50n);
  });

  it("sums multiple spend rows and allocation rows per period", () => {
    const r = computeBudget({
      periods: [periods[0]!],
      categories: [{ id: "a", rolloverMode: "reset" }],
      allocations: [
        { categoryId: "a", periodIndex: 0, amount: 70n },
        { categoryId: "a", periodIndex: 0, amount: 30n },
      ],
      moves: [],
      spent: [
        { categoryId: "a", periodIndex: 0, amount: 10n },
        { categoryId: "a", periodIndex: 0, amount: 15n },
      ],
    });
    expect(r[0]!.categories.a!.allocated).toBe(100n);
    expect(r[0]!.categories.a!.spent).toBe(25n);
    expect(r[0]!.categories.a!.available).toBe(75n);
  });

  it("handles moves between categories and from/to Unassigned", () => {
    const r = computeBudget(
      base(spendAll(0, 60n), [
        { from: "a", to: "b", periodIndex: 0, amount: 25n },
        { to: "a", periodIndex: 0, amount: 10n }, // from Unassigned
        { from: "c", periodIndex: 0, amount: 5n }, // back to Unassigned
      ]),
    );
    expect(r[0]!.categories.a).toMatchObject({ movesIn: 10n, movesOut: 25n, available: 25n });
    expect(r[0]!.categories.b).toMatchObject({ movesIn: 25n, movesOut: 0n, available: 65n });
    expect(r[0]!.categories.c).toMatchObject({ movesOut: 5n, available: 35n });
    // moved-in surplus carries on for carry_surplus
    expect(r[1]!.categories.b!.carriedIn).toBe(65n);
    expect(r[1]!.categories.a!.carriedIn).toBe(0n);
  });

  it("carries a deficit created by a move out under carry_both only", () => {
    const r = computeBudget(base([], [{ from: "a", to: "c", periodIndex: 0, amount: 130n }]));
    expect(r[0]!.categories.a!.available).toBe(-30n);
    expect(r[1]!.categories.a!.carriedIn).toBe(0n);
    expect(r[0]!.categories.c!.available).toBe(230n);
    expect(r[1]!.categories.c!.carriedIn).toBe(230n);
  });

  it("supports negative spend (refund) raising available", () => {
    const r = computeBudget(base([{ categoryId: "b", periodIndex: 0, amount: -20n }]));
    expect(r[0]!.categories.b!.available).toBe(120n);
    expect(r[1]!.categories.b!.carriedIn).toBe(120n);
  });

  it("handles categories with no activity and no periods", () => {
    expect(computeBudget({ periods: [], categories, allocations: [], moves: [], spent: [] })).toEqual([]);
    const r = computeBudget({ periods, categories, allocations: [], moves: [], spent: [] });
    expect(r[2]!.categories.c!.available).toBe(0n);
  });

  it("rejects bad indexes, unknown categories, and empty moves", () => {
    expect(() => computeBudget(base([{ categoryId: "a", periodIndex: 3, amount: 1n }]))).toThrow(RangeError);
    expect(() => computeBudget(base([{ categoryId: "zzz", periodIndex: 0, amount: 1n }]))).toThrow(/unknown/);
    expect(() => computeBudget(base([], [{ periodIndex: 0, amount: 1n }]))).toThrow(/from or to/);
  });

  it("does not mutate its input", () => {
    const input = base(spent);
    const copy = structuredClone(input);
    computeBudget(input);
    expect(input).toEqual(copy);
  });

  it("handles huge amounts exactly", () => {
    const big = 10n ** 20n;
    const r = computeBudget({
      periods: periods.slice(0, 2),
      categories: [{ id: "x", rolloverMode: "carry_both" }],
      allocations: [{ categoryId: "x", periodIndex: 0, amount: big }],
      moves: [],
      spent: [{ categoryId: "x", periodIndex: 0, amount: 1n }],
    });
    expect(r[1]!.categories.x!.carriedIn).toBe(big - 1n);
  });
});

describe("unassigned", () => {
  it("is income minus allocations", () => {
    expect(unassigned(1000n, [{ amount: 400n }, { amount: 350n }])).toBe(250n);
  });
  it("is zero when fully assigned and negative when over-assigned", () => {
    expect(unassigned(1000n, [{ amount: 1000n }])).toBe(0n);
    expect(unassigned(1000n, [{ amount: 1200n }])).toBe(-200n);
  });
  it("accounts for moves to and from Unassigned, ignoring category-to-category moves", () => {
    const moves = [
      { to: "a", amount: 50n }, // Unassigned -> a
      { from: "b", amount: 20n }, // b -> Unassigned
      { from: "a", to: "b", amount: 99n },
    ];
    expect(unassigned(1000n, [{ amount: 400n }], moves)).toBe(1000n - 400n - 50n + 20n);
  });
});
