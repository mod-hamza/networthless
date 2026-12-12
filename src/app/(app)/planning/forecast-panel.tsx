"use client";

import { useState, useTransition } from "react";
import { ForecastChart } from "@/components/charts/forecast-chart";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { forecastAction } from "./actions";
import type { ForecastDTO } from "./dto";
import { fmtDate, HORIZONS, type Horizon } from "./ui";

export function ForecastPanel({ initial }: { initial: ForecastDTO }) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pick = (h: Horizon) =>
    start(async () => {
      const r = await forecastAction({ horizonMonths: h });
      if ("error" in r) return setError(r.error);
      setError(null);
      setData(r.data);
    });

  const { currency, decimals } = data;
  const last = data.days[data.days.length - 1];
  const lowest = data.days.reduce<string | null>((m, d) => (m === null || BigInt(d.balance) < BigInt(m) ? d.balance : m), null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1" role="group" aria-label="Horizon">
          {HORIZONS.map((h) => (
            <Button key={h} size="sm" variant={data.horizonMonths === h ? "default" : "outline"} aria-pressed={data.horizonMonths === h} disabled={pending} onClick={() => pick(h)}>
              {h} months
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {data.accountCount} {data.accountCount === 1 ? "account" : "accounts"} · {currency}
        </p>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      {data.accountCount === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="empty-wallet" title="Nothing to forecast." body="Add a bank, cash or card account and the line appears." />
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label="Balance today">
              <Money minor={data.startBalance} currency={currency} decimals={decimals} />
            </StatCard>
            <StatCard label={`In ${data.horizonMonths} months`}>{last ? <Money minor={last.balance} currency={currency} decimals={decimals} /> : "-"}</StatCard>
            <StatCard label="Lowest point">{lowest ? <Money minor={lowest} currency={currency} decimals={decimals} /> : "-"}</StatCard>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Projected balance</CardTitle>
              <CardDescription>
                {data.firstNegativeDate ? (
                  <span className="text-destructive">
                    Goes below zero on {fmtDate(data.firstNegativeDate)}. {data.negativeDays} {data.negativeDays === 1 ? "day" : "days"} in the red.
                  </span>
                ) : (
                  "Stays above zero. The shaded band is the likely range, about 80%."
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className={pending ? "opacity-60 transition-opacity" : "transition-opacity"}>
              <ForecastChart days={data.days} currency={currency} decimals={decimals} />
              <p className="mt-3 text-xs text-muted-foreground">
                Built from balances, recurring items, installments, bills and expected income, plus a trailing average of other spending (
                <Money minor={data.dailySpend} currency={currency} decimals={decimals} /> a day).
              </p>
              {data.warnings.map((w) => (
                <p key={w} className="mt-1 text-xs text-muted-foreground">
                  {w}
                </p>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
