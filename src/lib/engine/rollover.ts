/**
 * Budget rollover engine (PRD 6.5). Pure over (allocations, moves, spend). Money = bigint minor units.
 * available = allocated + carriedIn + movesIn - movesOut - spent
 * carry_surplus carries max(0, available); carry_both carries available (deficit too); reset carries 0.
 */
export type RolloverMode = "reset" | "carry_surplus" | "carry_both";

export type BudgetInput = {
  periods: { start: string; end: string }[];
  categories: { id: string; rolloverMode: RolloverMode }[];
  allocations: { categoryId: string; periodIndex: number; amount: bigint }[];
  /** `from` undefined = from Unassigned; `to` undefined = back to Unassigned. */
  moves: { from?: string; to?: string; periodIndex: number; amount: bigint }[];
  spent: { categoryId: string; periodIndex: number; amount: bigint }[];
};

export type CategoryLine = {
  allocated: bigint;
  carriedIn: bigint;
  movesIn: bigint;
  movesOut: bigint;
  spent: bigint;
  available: bigint;
};

export type PeriodResult = {
  index: number;
  start: string;
  end: string;
  categories: Record<string, CategoryLine>;
};

export function carryOut(mode: RolloverMode, available: bigint): bigint {
  switch (mode) {
    case "reset":
      return 0n;
    case "carry_surplus":
      return available > 0n ? available : 0n;
    case "carry_both":
      return available;
  }
}

export function computeBudget(input: BudgetInput): PeriodResult[] {
  const n = input.periods.length;
  const known = new Set(input.categories.map((c) => c.id));
  const mk = () => input.periods.map(() => new Map<string, bigint>());
  const alloc = mk();
  const spent = mk();
  const mIn = mk();
  const mOut = mk();
  const add = (grid: Map<string, bigint>[], pi: number, cat: string | undefined, amt: bigint, what: string) => {
    if (cat === undefined) return;
    if (!Number.isInteger(pi) || pi < 0 || pi >= n) throw new RangeError(`${what}: periodIndex ${pi} out of range`);
    if (!known.has(cat)) throw new RangeError(`${what}: unknown category ${cat}`);
    grid[pi]!.set(cat, (grid[pi]!.get(cat) ?? 0n) + amt);
  };
  for (const a of input.allocations) add(alloc, a.periodIndex, a.categoryId, a.amount, "allocation");
  for (const s of input.spent) add(spent, s.periodIndex, s.categoryId, s.amount, "spent");
  for (const m of input.moves) {
    if (m.from === undefined && m.to === undefined) throw new RangeError("move needs from or to");
    add(mOut, m.periodIndex, m.from, m.amount, "move.from");
    add(mIn, m.periodIndex, m.to, m.amount, "move.to");
  }

  const carry = new Map<string, bigint>(input.categories.map((c) => [c.id, 0n]));
  const out: PeriodResult[] = [];
  for (let i = 0; i < n; i++) {
    const categories: Record<string, CategoryLine> = {};
    for (const c of input.categories) {
      const allocated = alloc[i]!.get(c.id) ?? 0n;
      const carriedIn = carry.get(c.id)!;
      const movesIn = mIn[i]!.get(c.id) ?? 0n;
      const movesOut = mOut[i]!.get(c.id) ?? 0n;
      const sp = spent[i]!.get(c.id) ?? 0n;
      const available = allocated + carriedIn + movesIn - movesOut - sp;
      categories[c.id] = { allocated, carriedIn, movesIn, movesOut, spent: sp, available };
      carry.set(c.id, carryOut(c.rolloverMode, available));
    }
    out.push({ index: i, start: input.periods[i]!.start, end: input.periods[i]!.end, categories });
  }
  return out;
}

/**
 * Envelope helper: income - allocations - moves out of Unassigned + moves back into Unassigned.
 * Moves with both from and to set are category-to-category and do not touch Unassigned.
 */
export function unassigned(
  incomeForPeriod: bigint,
  allocations: { amount: bigint }[],
  moves: { from?: string; to?: string; amount: bigint }[] = [],
): bigint {
  let u = incomeForPeriod;
  for (const a of allocations) u -= a.amount;
  for (const m of moves) {
    if (m.from === undefined && m.to !== undefined) u -= m.amount;
    else if (m.to === undefined && m.from !== undefined) u += m.amount;
  }
  return u;
}
