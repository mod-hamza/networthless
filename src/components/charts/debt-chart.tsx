"use client";

import { useMemo } from "react";
import { LineChart, type LineSeries } from "./line-chart";

export type DebtSeries = { name: string; balances: string[] };

/** Balance over time for each debt, the plan total, and the minimums-only total. */
export function DebtChart({
  dates,
  debts,
  planTotal,
  baselineTotal,
  currency,
  decimals,
}: {
  dates: string[];
  debts: DebtSeries[];
  planTotal: string[];
  baselineTotal: string[];
  currency: string;
  decimals: number;
}) {
  const series = useMemo<LineSeries[]>(
    () => [
      ...debts.map((d, i) => ({ name: d.name, values: d.balances, tone: (i % 2 === 0 ? "text" : "muted") as LineSeries["tone"] })),
      { name: "Plan total", values: planTotal, tone: "primary" },
      { name: "Minimums only", values: baselineTotal, tone: "danger" },
    ],
    [debts, planTotal, baselineTotal],
  );
  return <LineChart dates={dates} series={series} currency={currency} decimals={decimals} caption="Debt balance over time" csvName="debt-payoff" area={false} />;
}
