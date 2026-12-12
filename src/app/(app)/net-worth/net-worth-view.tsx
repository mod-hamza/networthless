"use client";

import { RefreshCwIcon } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { LineChart } from "@/components/charts/line-chart";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { addDays } from "@/lib/engine/cal";
import { rebuildHistoryAction } from "./actions";
import { AssetsTable, HoldingsTable, type AssetDTO, type HoldingDTO } from "./holdings-table";

export type { AssetDTO, HoldingDTO };

type Point = { date: string; assets: string; liabilities: string; net: string; byType: Record<string, string> };
type View = "net" | "assets" | "liabilities";

const RANGES = [
  { id: "1m", label: "1M", days: 30 },
  { id: "3m", label: "3M", days: 90 },
  { id: "6m", label: "6M", days: 180 },
  { id: "1y", label: "1Y", days: 365 },
  { id: "all", label: "All", days: null },
] as const;

const VIEWS: { id: View; label: string }[] = [
  { id: "net", label: "Net worth" },
  { id: "assets", label: "Assets" },
  { id: "liabilities", label: "Liabilities" },
];

const TYPE_LABEL: Record<string, string> = {
  cash: "Cash",
  bank: "Bank",
  credit_card: "Credit cards",
  loan: "Loans",
  mortgage: "Mortgages",
  investment: "Investments",
  crypto: "Crypto",
  asset: "Other assets",
};

export function NetWorthView({
  today,
  currency,
  decimals,
  current,
  points,
  holdings,
  assets,
}: {
  today: string;
  currency: string;
  decimals: number;
  current: { net: string; assets: string; liabilities: string; missingRates: string[] };
  points: Point[];
  holdings: HoldingDTO[];
  assets: AssetDTO[];
}) {
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("1y");
  const [view, setView] = useState<View>("net");
  const [pending, start] = useTransition();

  const shown = useMemo(() => {
    const r = RANGES.find((x) => x.id === range)!;
    if (r.days === null) return points;
    const from = addDays(today, -r.days);
    return points.filter((p) => p.date >= from);
  }, [points, range, today]);

  const dates = useMemo(() => shown.map((p) => p.date), [shown]);
  const series = useMemo(
    () => [{ name: VIEWS.find((v) => v.id === view)!.label, values: shown.map((p) => p[view]), tone: (view === "liabilities" ? "danger" : "primary") as "danger" | "primary" }],
    [shown, view],
  );
  const latest = points[points.length - 1];
  const breakdown = latest ? Object.entries(latest.byType).sort((a, b) => Math.abs(Number(b[1])) - Math.abs(Number(a[1]))) : [];

  const rebuild = () =>
    start(async () => {
      const r = await rebuildHistoryAction(addDays(today, -365));
      if ("error" in r) toast.error(r.error);
      else toast.success("History rebuilt from the last year.");
    });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Net worth"
        description="What you own minus what you owe, one day at a time."
        actions={
          <Button variant="outline" onClick={rebuild} disabled={pending}>
            <RefreshCwIcon className={pending ? "animate-spin motion-reduce:animate-none" : undefined} /> Rebuild history
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Net worth">
          <Money minor={current.net} currency={currency} decimals={decimals} />
        </StatCard>
        <StatCard label="Assets">
          <Money minor={current.assets} currency={currency} decimals={decimals} />
        </StatCard>
        <StatCard label="Liabilities">
          <Money minor={current.liabilities} currency={currency} decimals={decimals} />
        </StatCard>
      </div>
      {current.missingRates.length > 0 ? (
        <p className="text-sm text-muted-foreground">No FX rate for {current.missingRates.join(", ")}. Those accounts are left out until a rate exists.</p>
      ) : null}

      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>History</CardTitle>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex gap-1" role="group" aria-label="Series">
              {VIEWS.map((v) => (
                <Button key={v.id} size="sm" variant={view === v.id ? "default" : "outline"} aria-pressed={view === v.id} onClick={() => setView(v.id)}>
                  {v.label}
                </Button>
              ))}
            </div>
            <div className="flex gap-1" role="group" aria-label="Range">
              {RANGES.map((r) => (
                <Button key={r.id} size="sm" variant={range === r.id ? "secondary" : "ghost"} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>
                  {r.label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {shown.length < 2 ? (
            <EmptyState anim="empty-wallet" title="One data point is not a trend." body="History fills in daily. Rebuild it to backfill from your transactions." />
          ) : (
            <LineChart dates={dates} series={series} currency={currency} decimals={decimals} caption={`${series[0]!.name} history`} csvName={`net-worth-${view}`} />
          )}
        </CardContent>
      </Card>

      {breakdown.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>By account type</CardTitle>
            <CardDescription>As of {latest!.date}, in {currency}.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {breakdown.map(([type, minor]) => (
                <li key={type} className="flex items-center justify-between py-2">
                  <span>{TYPE_LABEL[type] ?? type}</span>
                  <Money minor={minor} currency={currency} decimals={decimals} />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <HoldingsTable holdings={holdings} today={today} />
      <AssetsTable assets={assets} today={today} />
    </div>
  );
}
