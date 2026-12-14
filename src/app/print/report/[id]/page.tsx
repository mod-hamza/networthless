import { notFound } from "next/navigation";
import { ReportChart } from "@/components/charts/report-chart";
import { getContext } from "@/server/auth/session";
import { NotFoundError, ValidationError } from "@/server/errors";
import { runSavedReport } from "@/server/services/report-definitions";
import { PrintReady } from "../../print-ready";

function describeFilters(f: Record<string, unknown>): string {
  const n = (k: string) => (Array.isArray(f[k]) ? (f[k] as unknown[]).length : 0);
  const parts: string[] = [];
  if (n("accountIds")) parts.push(`${n("accountIds")} account filter`);
  if (n("categoryIds")) parts.push(`${n("categoryIds")} category filter`);
  if (n("payeeIds")) parts.push(`${n("payeeIds")} payee filter`);
  if (n("tagIds")) parts.push(`${n("tagIds")} tag filter`);
  if (f.projectId) parts.push("project filter");
  if (f.amountMin) parts.push("minimum amount");
  if (f.amountMax) parts.push("maximum amount");
  return parts.length ? parts.join(", ") : "none";
}

export default async function PrintReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ mask?: string }>;
}) {
  const [{ id }, { mask }] = await Promise.all([params, searchParams]);
  const ctx = await getContext();
  let data;
  try {
    data = await runSavedReport(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ValidationError) notFound();
    throw e;
  }
  const { report, result } = data;
  const dims = result.dimensions;
  const canvas = result.rows.length === 0 || report.chartType === "table" || (report.chartType === "heatmap" && !(dims.length === 1 && dims[0] === "day")) ? 0 : 1;
  return (
    <article className="space-y-4">
      <header className="space-y-1 border-b pb-3">
        <h1 className="text-2xl font-semibold tracking-tight">{report.name}</h1>
        <p className="text-sm text-muted-foreground">
          {result.dateFrom} to {result.dateTo}
          {result.previousRange ? ` compared with ${result.previousRange.from} to ${result.previousRange.to}` : ""}
        </p>
        <p className="text-xs text-muted-foreground">
          {result.flow === "income" ? "Income" : "Spending"} in {result.baseCurrency}. Filters: {describeFilters(result.filters)}.
          {mask === "1" ? " Amounts masked." : ""}
        </p>
      </header>
      <div className="nw-avoid-break">
        <ReportChart result={result} chartType={report.chartType} height={320} />
      </div>
      <PrintReady charts={canvas} mask={mask === "1"} />
    </article>
  );
}
