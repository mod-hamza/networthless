/**
 * Debt payoff + loan extra-payment math (PRD 6.7, 6.9). Money = bigint minor units, rates = APR basis points.
 * Monthly interest = balance * aprBps / 120000, rounded half-even, accrued before each month's payment.
 * Months are 1-based: payoffMonth 3 means the balance reaches zero in the third monthly payment.
 */
export const MAX_MONTHS = 1200;

/** Integer division n/d with ROUND_HALF_EVEN. d > 0. */
export function divHalfEven(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("divisor must be positive");
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / d;
  const twice = (a % d) * 2n;
  if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

export function monthlyInterest(balance: bigint, aprBps: number): bigint {
  if (!Number.isInteger(aprBps) || aprBps < 0) throw new RangeError("aprBps must be a non-negative integer");
  return divHalfEven(balance * BigInt(aprBps), 120_000n);
}

export type Debt = { id: string; balance: bigint; aprBps: number; minPayment: bigint };
export type Strategy = "snowball" | "avalanche" | { order: string[] };

export type DebtResult = {
  id: string;
  /** 1-based month the debt reaches zero; 0 if it started at zero; null if not paid off within the cap. */
  payoffMonth: number | null;
  totalInterest: bigint;
  /** True when the minimum payment does not cover the first month's interest (balance never shrinks on minimums). */
  nonAmortizing: boolean;
};

export type PayoffRun = {
  debts: DebtResult[];
  /** Months until every debt is paid; null if not all paid within MAX_MONTHS. */
  months: number | null;
  totalInterest: bigint;
  converged: boolean;
  /** Payment priority actually used. */
  order: string[];
  /** balances[id][m] = balance after month m (index 0 = starting balance). All series same length. */
  balances: Record<string, bigint[]>;
  totalBalances: bigint[];
};

export type PayoffResult = PayoffRun & {
  baseline: PayoffRun;
  /** null when the plan or the baseline never pays off. */
  monthsSaved: number | null;
  interestSaved: bigint | null;
};

function priority(debts: Debt[], strategy: Strategy): string[] {
  const idx = new Map(debts.map((d, i) => [d.id, i]));
  if (typeof strategy === "object") {
    for (const id of strategy.order) if (!idx.has(id)) throw new RangeError(`Unknown debt in order: ${id}`);
    const seen = new Set(strategy.order);
    return [...strategy.order.filter((id, i) => strategy.order.indexOf(id) === i), ...debts.filter((d) => !seen.has(d.id)).map((d) => d.id)];
  }
  const sorted = [...debts].sort((a, b) => {
    if (strategy === "snowball") {
      if (a.balance !== b.balance) return a.balance < b.balance ? -1 : 1;
      if (a.aprBps !== b.aprBps) return b.aprBps - a.aprBps;
    } else {
      if (a.aprBps !== b.aprBps) return b.aprBps - a.aprBps;
      if (a.balance !== b.balance) return a.balance < b.balance ? -1 : 1;
    }
    return idx.get(a.id)! - idx.get(b.id)!;
  });
  return sorted.map((d) => d.id);
}

function run(debts: Debt[], order: string[], extraMonthly: bigint, rollover: boolean): PayoffRun {
  const byId = new Map(debts.map((d) => [d.id, d]));
  const bal = new Map(debts.map((d) => [d.id, d.balance]));
  const interest = new Map(debts.map((d) => [d.id, 0n]));
  const payoff = new Map<string, number | null>(debts.map((d) => [d.id, d.balance === 0n ? 0 : null]));
  const series: Record<string, bigint[]> = Object.fromEntries(debts.map((d) => [d.id, [d.balance]]));
  const totals: bigint[] = [debts.reduce((s, d) => s + d.balance, 0n)];
  const allMins = debts.reduce((s, d) => s + d.minPayment, 0n);

  let months = 0;
  const active = () => order.filter((id) => bal.get(id)! > 0n);
  while (active().length > 0 && months < MAX_MONTHS) {
    months++;
    const act = active();
    for (const id of act) {
      const i = monthlyInterest(bal.get(id)!, byId.get(id)!.aprBps);
      bal.set(id, bal.get(id)! + i);
      interest.set(id, interest.get(id)! + i);
    }
    let pool = rollover ? allMins + extraMonthly : act.reduce((s, id) => s + byId.get(id)!.minPayment, 0n) + extraMonthly;
    for (const id of act) {
      const pay = min(byId.get(id)!.minPayment, bal.get(id)!, pool);
      bal.set(id, bal.get(id)! - pay);
      pool -= pay;
    }
    for (const id of act) {
      if (pool <= 0n) break;
      const pay = min(pool, bal.get(id)!);
      bal.set(id, bal.get(id)! - pay);
      pool -= pay;
    }
    let total = 0n;
    for (const d of debts) {
      const b = bal.get(d.id)!;
      if (b === 0n && payoff.get(d.id) === null) payoff.set(d.id, months);
      series[d.id]!.push(b);
      total += b;
    }
    totals.push(total);
  }
  const converged = active().length === 0;
  return {
    debts: debts.map((d) => ({
      id: d.id,
      payoffMonth: payoff.get(d.id)!,
      totalInterest: interest.get(d.id)!,
      nonAmortizing: d.balance > 0n && d.minPayment <= monthlyInterest(d.balance, d.aprBps),
    })),
    months: converged ? months : null,
    totalInterest: [...interest.values()].reduce((s, v) => s + v, 0n),
    converged,
    order,
    balances: series,
    totalBalances: totals,
  };
}

function min(...v: bigint[]): bigint {
  return v.reduce((a, b) => (b < a ? b : a));
}

/**
 * Pay all minimums, then put the extra plus freed-up minimums on the highest-priority debt (rollover).
 * The baseline pays minimums only, each debt on its own, no extra and no rollover.
 */
export function simulatePayoff(debts: Debt[], strategy: Strategy, extraMonthly: bigint = 0n): PayoffResult {
  const ids = new Set<string>();
  for (const d of debts) {
    if (ids.has(d.id)) throw new RangeError(`Duplicate debt id ${d.id}`);
    ids.add(d.id);
    if (d.balance < 0n || d.minPayment < 0n) throw new RangeError("balance and minPayment must be >= 0");
    monthlyInterest(0n, d.aprBps);
  }
  if (extraMonthly < 0n) throw new RangeError("extraMonthly must be >= 0");
  const order = priority(debts, strategy);
  const plan = run(debts, order, extraMonthly, true);
  const baseline = run(debts, order, 0n, false);
  const both = plan.months !== null && baseline.months !== null;
  return {
    ...plan,
    baseline,
    monthsSaved: both ? baseline.months! - plan.months! : null,
    interestSaved: both ? baseline.totalInterest - plan.totalInterest : null,
  };
}

function amortize(
  balance: bigint,
  aprBps: number,
  payment: bigint,
  extraMonthly: bigint,
  oneOff?: { month: number; amount: bigint },
): { months: number | null; interest: bigint } {
  let bal = balance;
  let total = 0n;
  if (bal === 0n) return { months: 0, interest: 0n };
  for (let m = 1; m <= MAX_MONTHS; m++) {
    const i = monthlyInterest(bal, aprBps);
    bal += i;
    total += i;
    let pay = payment + extraMonthly + (oneOff && oneOff.month === m ? oneOff.amount : 0n);
    if (pay > bal) pay = bal;
    bal -= pay;
    if (bal === 0n) return { months: m, interest: total };
  }
  return { months: null, interest: total };
}

export type LoanExtraInput = {
  balance: bigint;
  aprBps: number;
  payment: bigint;
  extraMonthly?: bigint;
  extraOneOff?: { month: number; amount: bigint };
};

export type LoanExtraResult = {
  /** True when the regular payment does not cover the first month's interest; the baseline never pays off. */
  nonAmortizing: boolean;
  baselineMonths: number | null;
  baselineInterest: bigint | null;
  newPayoffMonth: number | null;
  newInterest: bigint | null;
  monthsSaved: number | null;
  interestSaved: bigint | null;
};

export function loanExtraPayment(input: LoanExtraInput): LoanExtraResult {
  const { balance, aprBps, payment } = input;
  if (balance < 0n || payment < 0n) throw new RangeError("balance and payment must be >= 0");
  const extraMonthly = input.extraMonthly ?? 0n;
  if (extraMonthly < 0n || (input.extraOneOff && input.extraOneOff.amount < 0n)) {
    throw new RangeError("extra payments must be >= 0");
  }
  if (input.extraOneOff && (!Number.isInteger(input.extraOneOff.month) || input.extraOneOff.month < 1)) {
    throw new RangeError("extraOneOff.month must be an integer >= 1");
  }
  const nonAmortizing = balance > 0n && payment <= monthlyInterest(balance, aprBps);
  const base = nonAmortizing ? { months: null, interest: 0n } : amortize(balance, aprBps, payment, 0n);
  const next = amortize(balance, aprBps, payment, extraMonthly, input.extraOneOff);
  const ok = base.months !== null && next.months !== null;
  return {
    nonAmortizing,
    baselineMonths: base.months,
    baselineInterest: base.months === null ? null : base.interest,
    newPayoffMonth: next.months,
    newInterest: next.months === null ? null : next.interest,
    monthsSaved: ok ? base.months! - next.months! : null,
    interestSaved: ok ? base.interest - next.interest : null,
  };
}
