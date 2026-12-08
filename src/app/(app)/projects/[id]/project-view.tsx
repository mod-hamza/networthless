"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { DonutChart, type DonutSlice } from "@/components/charts";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { progressTone } from "../../budgets/progress-tone";
import { noChildrenAction, setExcludeAction } from "../actions";
import { DailyBars, type DayPoint } from "./daily-bars";

export type ProjectViewData = {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  excludeFromBudgets: boolean;
  budget: { amount: string; currency: string; decimals: number } | null;
  spent: string;
  pct: number;
  perCurrency: { currency: string; decimals: number; spent: string }[];
  /** Currency shown in the charts. */
  chartCurrency: string;
  chartDecimals: number;
  slices: DonutSlice[];
  days: DayPoint[];
};

export function ProjectView({ data }: { data: ProjectViewData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const range = data.startDate && data.endDate ? `${data.startDate} to ${data.endDate}` : (data.startDate ?? "No dates set");

  return (
    <div className="space-y-6">
      <PageHeader
        title={data.name}
        description={range}
        actions={
          <Button asChild variant="outline">
            <Link href={`/transactions?projectId=${data.id}`}>View transactions</Link>
          </Button>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Budget</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.budget ? (
              <>
                <Progress value={data.pct} className={progressTone(data.pct)} aria-label="Project budget used" />
                <p className="text-sm">
                  <Money minor={data.spent} currency={data.budget.currency} decimals={data.budget.decimals} />
                  <span className="text-muted-foreground">
                    {" of "}
                    <Money minor={data.budget.amount} currency={data.budget.currency} decimals={data.budget.decimals} /> ({data.pct}%)
                  </span>
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No budget set. Spending is still tracked.</p>
            )}
            <div className="space-y-1 border-t pt-3 text-sm">
              <p className="text-xs text-muted-foreground">Totals per currency, never converted</p>
              {data.perCurrency.length === 0 ? <p className="text-muted-foreground">Nothing spent yet.</p> : null}
              {data.perCurrency.map((c) => (
                <div key={c.currency} className="flex justify-between">
                  <span>{c.currency}</span>
                  <Money minor={c.spent} currency={c.currency} decimals={c.decimals} />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3 border-t pt-3 text-sm">
              <label htmlFor="pv-ex" className="min-w-0">
                Exclude from normal budgets
              </label>
              <Switch
                id="pv-ex"
                checked={data.excludeFromBudgets}
                disabled={pending}
                onCheckedChange={(v) =>
                  start(async () => {
                    await setExcludeAction({ id: data.id, exclude: v });
                    router.refresh();
                  })
                }
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By category ({data.chartCurrency})</CardTitle>
          </CardHeader>
          <CardContent>
            {data.slices.length === 0 ? (
              <EmptyState anim="empty-wallet" title="No spending yet." body="Tag a transaction with this project and it shows up here." />
            ) : (
              <DonutChart
                slices={data.slices}
                currency={data.chartCurrency}
                decimals={data.chartDecimals}
                dateFrom={data.startDate ?? "1970-01-01"}
                dateTo={data.endDate ?? "2999-12-31"}
                loadChildren={noChildrenAction}
              />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">By day ({data.chartCurrency})</CardTitle>
        </CardHeader>
        <CardContent>
          {data.days.length === 0 ? (
            <p className="text-sm text-muted-foreground">No days to chart.</p>
          ) : (
            <DailyBars days={data.days} currency={data.chartCurrency} decimals={data.chartDecimals} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
