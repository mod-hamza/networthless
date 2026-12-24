import Link from "next/link";
import type { ReactNode } from "react";
import { ReportChart, type ReportChartType } from "@/components/charts/report-chart";
import { BudgetBars, DonutChart, IncomeExpenseChart, type BudgetBarLine, type DonutSlice, type IncomeExpensePointProps } from "@/components/charts";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { WidgetType } from "@/server/services/dashboard";
import { loadSubcategoriesAction } from "@/app/(app)/dashboard/actions";
import type { ReportResult } from "@/server/services/reports";
import { UpcomingBillsWidget, type UpcomingBillItem } from "./widgets/upcoming-bills";
import type { ResolvedPeriod } from "./period";

export { WIDGET_META } from "./meta";

export type DashboardData = {
  /** Drafts waiting in the review queue. */
  reviewCount: number;
  bills: UpcomingBillItem[];
  savedReports: { id: string; name: string; chartType: ReportChartType; result: ReportResult }[];
  base: { code: string; decimals: number };
  period: ResolvedPeriod;
  netWorth: { assets: string; liabilities: string; netWorth: string; missingRates: string[] };
  balances: {
    id: string;
    name: string;
    type: string;
    currency: string;
    baseAvailableMinor: string | null;
    isLiability: boolean;
    includeInNetWorth: boolean;
  }[];
  spending: { total: string; items: DonutSlice[] };
  income: { granularity: "month" | "week"; points: IncomeExpensePointProps[] };
  budget: { name: string; periodLabel: string; lines: BudgetBarLine[]; overallPct: number } | null;
  recent: {
    id: string;
    date: string;
    amountMinor: string;
    currency: string;
    decimals: number;
    payee: string;
    categoryName: string | null;
    accountName: string;
  }[];
};

function Frame({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("h-full gap-3 overflow-hidden", className)}>
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col overflow-auto">{children}</CardContent>
    </Card>
  );
}

function NetWorthWidget({ d }: { d: DashboardData }) {
  return (
    <StatCard
      label="Net worth"
      className="h-full"
      hint={
        d.netWorth.missingRates.length ? (
          <span>No exchange rate for {d.netWorth.missingRates.join(", ")}, so those accounts are left out.</span>
        ) : (
          <span>
            Assets <Money minor={d.netWorth.assets} currency={d.base.code} decimals={d.base.decimals} /> · Debts{" "}
            <Money minor={d.netWorth.liabilities} currency={d.base.code} decimals={d.base.decimals} />
          </span>
        )
      }
    >
      <Money minor={d.netWorth.netWorth} currency={d.base.code} decimals={d.base.decimals} />
    </StatCard>
  );
}

function BalancesWidget({ d }: { d: DashboardData }) {
  return (
    <Frame title="Account balances">
      {d.balances.length === 0 ? (
        <EmptyState anim="empty-wallet" className="py-4" title="No accounts yet" body="Add one and this list stops being decorative." />
      ) : (
        <ul className="divide-y text-sm">
          {d.balances.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate">
                {a.name} <Badge variant="outline">{a.currency}</Badge>
              </span>
              {a.baseAvailableMinor === null ? (
                <span className="text-xs text-muted-foreground">No exchange rate</span>
              ) : (
                <Money minor={a.baseAvailableMinor} currency={d.base.code} decimals={d.base.decimals} className={a.isLiability ? "text-muted-foreground" : ""} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

function DonutWidget({ d }: { d: DashboardData }) {
  const { items, total } = d.spending;
  return (
    <Frame title={`Spending by category · ${d.period.label}`}>
      {items.length === 0 ? (
        <EmptyState anim="empty-wallet" className="py-4" title="Nothing spent." body="Either very disciplined or very new." />
      ) : (
        <>
          <p className="text-2xl font-semibold tracking-tight">
            <Money minor={total} currency={d.base.code} decimals={d.base.decimals} />
          </p>
          <DonutChart
            slices={items}
            currency={d.base.code}
            decimals={d.base.decimals}
            dateFrom={d.period.dateFrom}
            dateTo={d.period.dateTo}
            loadChildren={loadSubcategoriesAction}
          />
        </>
      )}
    </Frame>
  );
}

function IncomeWidget({ d }: { d: DashboardData }) {
  const empty = d.income.points.every((p) => p.incomeMinor === "0" && p.expenseMinor === "0");
  return (
    <Frame title={`Income vs expenses · ${d.period.label}`}>
      {empty ? (
        <EmptyState anim="coin-drop" className="py-4" title="No money moved." body="Income and expenses show up here once there is some." />
      ) : (
        <IncomeExpenseChart points={d.income.points} granularity={d.income.granularity} currency={d.base.code} decimals={d.base.decimals} />
      )}
    </Frame>
  );
}

function BudgetWidget({ d }: { d: DashboardData }) {
  return (
    <Frame title={d.budget ? `Budget vs actual · ${d.budget.name}` : "Budget vs actual"}>
      {!d.budget || d.budget.lines.length === 0 ? (
        <EmptyState anim="coin-drop" className="py-4" title="No budget to compare" body="Make a budget and add categories. Then the bars have something to judge." />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{d.budget.overallPct}% used · {d.budget.periodLabel}</p>
          <BudgetBars lines={d.budget.lines} currency={d.base.code} decimals={d.base.decimals} periodLabel={d.budget.periodLabel} />
        </>
      )}
    </Frame>
  );
}

function RecentWidget({ d }: { d: DashboardData }) {
  return (
    <Frame title="Recent transactions">
      {d.recent.length === 0 ? (
        <EmptyState anim="empty-wallet" className="py-4" title="Nothing yet" body="Transactions land here the moment you add one." />
      ) : (
        <>
          <ul className="divide-y text-sm">
            {d.recent.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate">{t.payee}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {t.date} · {t.categoryName ?? "Uncategorized"} · {t.accountName}
                  </span>
                </span>
                <Money minor={t.amountMinor} currency={t.currency} decimals={t.decimals} signed />
              </li>
            ))}
          </ul>
          <Link href="/transactions" className="mt-2 text-xs text-primary underline-offset-4 hover:underline">
            All transactions
          </Link>
        </>
      )}
    </Frame>
  );
}

function ReviewWidget({ d }: { d: DashboardData }) {
  return (
    <StatCard
      label="Review queue"
      value={d.reviewCount}
      className="h-full"
      hint={
        d.reviewCount === 0 ? (
          "Nothing to review, which is the best kind of queue."
        ) : (
          <Link href="/review" className="text-primary underline-offset-4 hover:underline">
            Review {d.reviewCount === 1 ? "it" : "them"}
          </Link>
        )
      }
    />
  );
}

function SavedReportsWidget({ d }: { d: DashboardData }) {
  return (
    <Frame title="Saved reports">
      {d.savedReports.length === 0 ? (
        <EmptyState anim="coin-drop" className="py-4" title="No saved reports" body="Build one under Reports and save it. It will show up here." />
      ) : (
        <div className="space-y-6">
          {d.savedReports.map((r) => (
            <div key={r.id} className="space-y-2">
              <Link href={`/reports/${r.id}`} className="text-sm font-medium underline-offset-4 hover:underline">
                {r.name}
              </Link>
              <ReportChart result={r.result} chartType={r.chartType} height={220} />
            </div>
          ))}
        </div>
      )}
    </Frame>
  );
}

/** One element per widget type. A type used several times in a layout reuses its element. */
export function buildWidgetNodes(d: DashboardData): Record<WidgetType, ReactNode> {
  return {
    "net-worth": <NetWorthWidget d={d} />,
    "account-balances": <BalancesWidget d={d} />,
    "spending-donut": <DonutWidget d={d} />,
    "income-expenses": <IncomeWidget d={d} />,
    "budget-bars": <BudgetWidget d={d} />,
    "recent-transactions": <RecentWidget d={d} />,
    "review-queue": <ReviewWidget d={d} />,
    "upcoming-bills": <UpcomingBillsWidget bills={d.bills} />,
    "saved-reports": <SavedReportsWidget d={d} />,
  };
}
