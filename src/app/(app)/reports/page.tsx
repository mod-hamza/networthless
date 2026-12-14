import Link from "next/link";
import { BarRank } from "@/components/charts/bar-rank";
import { CalendarHeatmap } from "@/components/charts/heatmap";
import { TrendChart } from "@/components/charts/trend-chart";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { todayInTz } from "@/lib/dates";
import { addDays, addMonths } from "@/lib/engine";
import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { getHousehold } from "@/server/services/household";
import { listProjects } from "@/server/services/projects";
import { listReportDefinitions } from "@/server/services/report-definitions";
import { categoryTrends, dailySpending, spendingByCategory, topPayees } from "@/server/services/reports";
import { listTags } from "@/server/services/tags";
import { loadTrendsAction } from "./actions";
import { Builder } from "./builder";
import { SavedList } from "./saved-list";

export const metadata = { title: "Reports" };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const ctx = await getContext();
  const hh = await getHousehold(ctx, {});
  const today = todayInTz(hh.timezone);
  const yearFrom = addMonths(`${today.slice(0, 7)}-01`, -11);
  const cur = { code: hh.baseCurrency, decimals: hh.baseCurrencyDecimals };

  const [daily, trends, topCats, bySpend, byCount, saved, accounts, tree, tags, projects] = await Promise.all([
    dailySpending(ctx, { dateFrom: yearFrom, dateTo: today }),
    categoryTrends(ctx, { from: yearFrom, to: today, granularity: "month" }),
    spendingByCategory(ctx, { dateFrom: yearFrom, dateTo: today }),
    topPayees(ctx, { dateFrom: addDays(today, -89), dateTo: today, by: "amount", limit: 10 }),
    topPayees(ctx, { dateFrom: addDays(today, -89), dateTo: today, by: "count", limit: 10 }),
    listReportDefinitions(ctx, {}),
    listAccounts(ctx, {}),
    listCategoryTree(ctx, {}),
    listTags(ctx, {}),
    listProjects(ctx, {}),
  ]);

  const flat = tree.flatMap((n) => [n, ...n.children]);
  const catOptions = topCats.items.filter((c) => c.categoryId).map((c) => ({ id: c.categoryId!, name: c.name }));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Reports"
        description="Charts for the money that already left. Click anything to see the transactions behind it."
        actions={
          <Link href="/net-worth" className="text-sm text-primary underline-offset-4 hover:underline">
            Net worth
          </Link>
        }
      />
      <Tabs defaultValue={tab === "builder" || tab === "saved" ? tab : "overview"} className="space-y-4">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="builder">Builder</TabsTrigger>
          <TabsTrigger value="saved">Saved ({saved.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium text-muted-foreground">Daily spending, last 12 months</CardTitle>
            </CardHeader>
            <CardContent>
              {daily.days.length === 0 ? (
                <EmptyState anim="empty-wallet" className="py-4" title="Nothing spent." body="Either very disciplined or very new." />
              ) : (
                <CalendarHeatmap days={daily.days} from={yearFrom} to={today} currency={cur.code} decimals={cur.decimals} />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium text-muted-foreground">Category trends</CardTitle>
            </CardHeader>
            <CardContent>
              {trends.series.length === 0 ? (
                <EmptyState anim="coin-drop" className="py-4" title="No trends yet" body="Trends need a few months of spending to have a direction." />
              ) : (
                <TrendChart
                  data={{ granularity: trends.granularity, buckets: trends.buckets, series: trends.series }}
                  options={catOptions}
                  initialIds={trends.series.flatMap((s) => (s.categoryId ? [s.categoryId] : []))}
                  loadTrends={loadTrendsAction}
                  currency={cur.code}
                  decimals={cur.decimals}
                />
              )}
            </CardContent>
          </Card>
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-medium text-muted-foreground">Top payees by spend, last 90 days</CardTitle>
              </CardHeader>
              <CardContent>
                {bySpend.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No payees yet.</p>
                ) : (
                  <BarRank
                    items={bySpend.items.map((p) => ({ id: p.payeeId, name: p.name, value: p.totalMinor }))}
                    currency={cur.code}
                    decimals={cur.decimals}
                    caption="Top payees by spend"
                    csvName="top-payees-by-spend"
                    dateFrom={addDays(today, -89)}
                    dateTo={today}
                  />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-medium text-muted-foreground">Top payees by visits, last 90 days</CardTitle>
              </CardHeader>
              <CardContent>
                {byCount.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No payees yet.</p>
                ) : (
                  <BarRank
                    items={byCount.items.map((p) => ({ id: p.payeeId, name: p.name, value: String(p.count) }))}
                    unit="count"
                    currency={cur.code}
                    decimals={cur.decimals}
                    caption="Top payees by count"
                    csvName="top-payees-by-count"
                    dateFrom={addDays(today, -89)}
                    dateTo={today}
                  />
                )}
              </CardContent>
            </Card>
          </div>
          <p className="text-sm text-muted-foreground">
            Monthly summary: <a className="text-primary underline-offset-4 hover:underline" href="/api/reports/monthly/pdf">export PDF</a>
          </p>
        </TabsContent>

        <TabsContent value="builder">
          <Builder
            options={{
              accounts: accounts.map((a) => ({ id: a.id, name: a.name })),
              categories: flat.map((c) => ({ id: c.id, name: c.name })),
              tags: tags.map((t) => ({ id: t.id, name: t.name })),
              projects: projects.map((p) => ({ id: p.id, name: p.name })),
            }}
          />
        </TabsContent>

        <TabsContent value="saved">
          {saved.length === 0 ? (
            <EmptyState anim="empty-wallet" title="No saved reports" body="Build one in the Builder tab. It will wait here, unlike most budgets." />
          ) : (
            <SavedList
              items={saved.map((r) => ({
                id: r.id,
                name: r.name,
                chartType: r.chartType,
                shared: r.shared,
                summary: `${r.definition.dimensions.join(" + ") || "total"} · ${r.definition.measures.join(", ")} · ${r.definition.range.replace(/_/g, " ")}`,
              }))}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
