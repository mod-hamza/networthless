import { ReportChart } from "@/components/charts/report-chart";
import { Money } from "@/components/money";
import { todayInTz } from "@/lib/dates";
import { addDays, addMonths } from "@/lib/engine";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";
import { runReport } from "@/server/services/reports";
import { PrintReady } from "../print-ready";

export default async function PrintMonthlyPage({ searchParams }: { searchParams: Promise<{ month?: string; mask?: string }> }) {
  const { month, mask } = await searchParams;
  const ctx = await getContext();
  const hh = await getHousehold(ctx, {});
  const thisMonth = `${todayInTz(hh.timezone).slice(0, 7)}-01`;
  const first = month && /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : addMonths(thisMonth, -1);
  const last = addDays(addMonths(first, 1), -1);
  const base = { dateFrom: first, dateTo: last, measures: ["sum" as const] };

  const [byCat, byPayee, byDay, income] = await Promise.all([
    runReport(ctx, { ...base, dimensions: ["category"], comparison: "previous_period" }),
    runReport(ctx, { ...base, dimensions: ["payee"], limit: 10 }),
    runReport(ctx, { ...base, dimensions: ["day"] }),
    runReport(ctx, { ...base, flow: "income" }),
  ]);
  const spent = byCat.totals.sum ?? "0";
  const earned = income.totals.sum ?? "0";
  const net = (BigInt(earned) - BigInt(spent)).toString();
  const has = (r: { rows: unknown[] }) => (r.rows.length > 0 ? 1 : 0);
  const charts = has(byCat) + has(byPayee) + (byDay.rows.some((r) => r.values.sum !== "0") ? 1 : 0);
  const cur = { currency: byCat.baseCurrency, decimals: byCat.decimals };

  return (
    <article className="space-y-5">
      <header className="space-y-1 border-b pb-3">
        <h1 className="text-2xl font-semibold tracking-tight">Monthly summary, {first.slice(0, 7)}</h1>
        <p className="text-sm text-muted-foreground">
          {first} to {last}, in {cur.currency}. Transfers excluded.{mask === "1" ? " Amounts masked." : ""}
        </p>
      </header>
      <dl className="grid grid-cols-3 gap-3 text-sm nw-avoid-break">
        {[
          ["Income", earned],
          ["Spending", spent],
          ["Net", net],
        ].map(([label, v]) => (
          <div key={label} className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold">
              <Money minor={v!} {...cur} />
            </dd>
          </div>
        ))}
      </dl>
      <section className="space-y-2 nw-avoid-break">
        <h2 className="font-medium">Spending by category</h2>
        <ReportChart result={byCat} chartType="donut" height={300} />
      </section>
      <section className="space-y-2 nw-avoid-break">
        <h2 className="font-medium">Top payees</h2>
        <ReportChart result={byPayee} chartType="bar" height={260} />
      </section>
      <section className="space-y-2 nw-avoid-break">
        <h2 className="font-medium">Daily spending</h2>
        <ReportChart result={byDay} chartType="heatmap" />
      </section>
      <section className="space-y-2 nw-avoid-break">
        <h2 className="font-medium">Category detail</h2>
        <ReportChart result={byCat} chartType="table" />
      </section>
      <PrintReady charts={charts} mask={mask === "1"} />
    </article>
  );
}
