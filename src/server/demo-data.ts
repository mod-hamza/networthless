/**
 * Pure demo-data generator (no DB). Amounts are in USD-equivalent major units; demo.ts converts them
 * to each account's currency. A seeded PRNG keeps the output stable for a given "today".
 */

/** Approximate USD value of one unit. Unknown currencies fall back to 1. */
export const DEMO_USD_PER: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  AED: 0.2723,
  GBP: 1.27,
  CAD: 0.73,
  AUD: 0.66,
  CHF: 1.12,
  JPY: 0.0067,
  INR: 0.012,
  SAR: 0.2666,
  EGP: 0.02,
  PKR: 0.0036,
};

export const usdPer = (code: string): number => DEMO_USD_PER[code] ?? 1;

/** Base household currency, AED and EUR (swapping in USD when the base already is one of those). */
export function pickDemoCurrencies(base: string): [string, string, string] {
  const rest = ["AED", "EUR", "USD"].filter((c) => c !== base);
  return [base, rest[0]!, rest[1]!];
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type DemoAccountKey = "bank" | "cash" | "card" | "loan" | "invest";

export type DemoAccountSpec = {
  key: DemoAccountKey;
  name: string;
  type: "bank" | "cash" | "credit_card" | "loan" | "investment";
  /** Index into the three demo currencies: 0 = base, 1 = second, 2 = third. */
  ccy: 0 | 1 | 2;
  openingUsd: number;
  extra?: {
    creditLimitUsd?: number;
    apr?: string;
    statementDay?: number;
    dueDay?: number;
    loanTermMonths?: number;
    loanPaymentUsd?: number;
    institution?: string;
  };
};

export type DemoEvent =
  | { kind: "tx"; key?: string; account: DemoAccountKey; date: string; usd: number; category: string | null; payee: string; notes?: string }
  | { kind: "refund"; ofKey: string; date: string; usd: number }
  | { kind: "transfer"; from: DemoAccountKey; to: DemoAccountKey; date: string; usd: number };

export type DemoBudgetLine = {
  category: string;
  usd: number;
  rollover: "reset" | "carry_surplus" | "carry_both";
};

export type DemoPlan = {
  startDate: string;
  accounts: DemoAccountSpec[];
  events: DemoEvent[];
  budgetName: string;
  budgetLines: DemoBudgetLine[];
  /** First day of each month covered, oldest first. */
  monthStarts: string[];
};

export const ACCOUNTS: DemoAccountSpec[] = [
  { key: "bank", name: "Everyday Bank", type: "bank", ccy: 0, openingUsd: 4200, extra: { institution: "Demo Bank" } },
  { key: "cash", name: "Wallet Cash", type: "cash", ccy: 1, openingUsd: 300 },
  {
    key: "card",
    name: "Rewards Card",
    type: "credit_card",
    ccy: 0,
    openingUsd: 0,
    extra: { creditLimitUsd: 6000, apr: "22.9", statementDay: 20, dueDay: 12, institution: "Demo Bank" },
  },
  {
    key: "loan",
    name: "Car Loan",
    type: "loan",
    ccy: 0,
    openingUsd: -9000,
    extra: { apr: "6.5", loanTermMonths: 48, loanPaymentUsd: 420, institution: "Demo Lender" },
  },
  { key: "invest", name: "Brokerage", type: "investment", ccy: 2, openingUsd: 12000, extra: { institution: "Demo Broker" } },
];

const pad = (n: number) => String(n).padStart(2, "0");

export function addMonths(date: string, delta: number): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}-01`;
}

export function buildDemoPlan(today: string): DemoPlan {
  const rnd = mulberry32(20240607);
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

  const thisMonth = `${today.slice(0, 7)}-01`;
  const monthStarts = [5, 4, 3, 2, 1, 0].map((o) => addMonths(thisMonth, -o));
  const events: DemoEvent[] = [];
  const day = (ms: string, d: number) => `${ms.slice(0, 8)}${pad(Math.min(Math.max(d, 1), 28))}`;
  const past = (date: string) => date <= today;

  const groceryStores = ["Fresh Mart", "Green Basket", "Corner Grocer", "Harvest Foods"];
  const restaurants = ["Pasta House", "Sushi Ko", "The Grill Room", "Taco Corner", "Bistro 44"];
  const coffeeShops = ["Bean There", "Daily Grind"];

  monthStarts.forEach((ms, mi) => {
    const tx = (e: Omit<Extract<DemoEvent, { kind: "tx" }>, "kind">) => {
      if (past(e.date)) events.push({ kind: "tx", ...e });
    };
    const transfer = (from: DemoAccountKey, to: DemoAccountKey, d: number, usd: number) => {
      const date = day(ms, d);
      if (past(date)) events.push({ kind: "transfer", from, to, date, usd });
    };

    tx({ account: "bank", date: day(ms, 1), usd: 5200, category: "Salary", payee: "Acme Corp Payroll" });
    tx({ account: "bank", date: day(ms, 3), usd: -1500, category: "Rent", payee: "Landlord Properties" });
    tx({ account: "bank", date: day(ms, 10), usd: -round2(between(80, 140)), category: "Utilities", payee: "City Utilities" });
    tx({ account: "bank", date: day(ms, 6), usd: -39.9, category: "Internet", payee: "FiberNet" });
    tx({ account: "card", date: day(ms, 8), usd: -15.99, category: "Streaming", payee: "Streamflix" });
    tx({ account: "card", date: day(ms, 12), usd: -10.99, category: "Streaming", payee: "Tunes Premium" });
    tx({ account: "card", date: day(ms, 15), usd: -2.99, category: "Software", payee: "CloudDrive" });
    tx({ account: "card", date: day(ms, 5), usd: -45, category: "Memberships", payee: "Iron Gym" });
    if (mi === 1 || mi === 4) {
      tx({ account: "bank", date: day(ms, 20), usd: round2(between(600, 1100)), category: "Freelance", payee: "Side Project Client" });
    }

    for (let i = 0; i < 8; i++) {
      tx({
        account: rnd() < 0.6 ? "card" : "bank",
        date: day(ms, 1 + Math.floor(rnd() * 28)),
        usd: -round2(between(28, 110)),
        category: "Supermarket",
        payee: pick(groceryStores),
      });
    }
    for (let i = 0; i < 6; i++) {
      tx({
        account: "card",
        date: day(ms, 1 + Math.floor(rnd() * 28)),
        usd: -round2(between(14, 68)),
        category: "Restaurants",
        payee: pick(restaurants),
      });
    }
    for (let i = 0; i < 5; i++) {
      tx({
        account: "cash",
        date: day(ms, 1 + Math.floor(rnd() * 28)),
        usd: -round2(between(3, 7)),
        category: "Coffee",
        payee: pick(coffeeShops),
      });
    }
    for (let i = 0; i < 2; i++) {
      tx({
        account: "card",
        date: day(ms, 2 + Math.floor(rnd() * 26)),
        usd: -round2(between(38, 72)),
        category: "Fuel",
        payee: "Shell Station",
      });
    }

    transfer("bank", "invest", 4, 500);
    transfer("bank", "cash", 2, 250);
    transfer("bank", "card", 13, 650);
    transfer("bank", "loan", 7, 420);
  });

  // The anomaly: one very large purchase.
  const anomalyDate = day(monthStarts[2]!, 17);
  if (past(anomalyDate)) {
    events.push({ kind: "tx", account: "card", date: anomalyDate, usd: -2899, category: "Hobbies", payee: "Pixel Electronics", notes: "Demo anomaly: way above usual spend" });
  }
  // A purchase that gets refunded.
  const jacketDate = day(monthStarts[4]!, 9);
  if (past(jacketDate)) {
    events.push({ kind: "tx", key: "jacket", account: "card", date: jacketDate, usd: -129.5, category: "Clothing", payee: "Northline Outfitters" });
    const refundDate = day(monthStarts[4]!, 16);
    events.push({ kind: "refund", ofKey: "jacket", date: past(refundDate) ? refundDate : today, usd: 129.5 });
  }

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === "refund" ? 1 : 0));

  return {
    startDate: monthStarts[0]!,
    accounts: ACCOUNTS,
    events,
    budgetName: "Demo monthly budget",
    budgetLines: [
      { category: "Supermarket", usd: 600, rollover: "carry_both" },
      { category: "Restaurants", usd: 300, rollover: "carry_surplus" },
      { category: "Coffee", usd: 30, rollover: "reset" },
      { category: "Fuel", usd: 140, rollover: "reset" },
      { category: "Streaming", usd: 30, rollover: "reset" },
      { category: "Utilities", usd: 120, rollover: "carry_surplus" },
      { category: "Hobbies", usd: 150, rollover: "carry_both" },
    ],
    monthStarts,
  };
}

/** Month-start FX rows (units of `from` in base) with a small seeded drift. */
export function buildDemoFx(base: string, others: string[], monthStarts: string[], today: string) {
  const rnd = mulberry32(777);
  const rows: { date: string; from: string; to: string; rate: string }[] = [];
  const dates = [addMonths(monthStarts[0]!, -1), ...monthStarts, today];
  for (const from of others) {
    const mid = usdPer(from) / usdPer(base);
    for (const date of new Set(dates)) {
      const drift = 1 + (rnd() - 0.5) * 0.02;
      rows.push({ date, from, to: base, rate: (mid * drift).toFixed(12) });
    }
  }
  return rows;
}
