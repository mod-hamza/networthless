"use client";

import { DownloadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { Money, useHydratedPrivacy } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import type { ReportResult } from "@/server/services/reports";
import { ChartShell } from "./chart-shell";
import { downloadCsv } from "./csv";
import { esc, MASK, moneyText, PALETTE, plot } from "./format";
import { CalendarHeatmap } from "./heatmap";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type ReportChartType = "bar" | "line" | "donut" | "table" | "heatmap";
type Result = Pick<
  ReportResult,
  "baseCurrency" | "decimals" | "dimensions" | "measures" | "dateFrom" | "dateTo" | "filters" | "comparison" | "rows" | "totals"
>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export const DIMENSION_LABEL: Record<string, string> = {
  category: "Category",
  subcategory: "Subcategory",
  payee: "Payee",
  tag: "Tag",
  account: "Account",
  project: "Project",
  day: "Day",
  week: "Week",
  month: "Month",
};
export const MEASURE_LABEL: Record<string, string> = { sum: "Total", count: "Count", avg: "Average", median: "Median" };

/** /transactions link for one result row: the report's filters, narrowed by the row's dimension keys. */
export function drillHref(r: Pick<Result, "dimensions" | "dateFrom" | "dateTo" | "filters">, keys: { id: string }[]): string {
  let from = r.dateFrom;
  let to = r.dateTo;
  const lists: Record<string, string[]> = {
    accounts: r.filters.accountIds ?? [],
    categories: r.filters.categoryIds ?? [],
    payees: r.filters.payeeIds ?? [],
    tags: r.filters.tagIds ?? [],
  };
  r.dimensions.forEach((d, i) => {
    const id = keys[i]?.id;
    if (!id) return;
    if (d === "day") from = to = id;
    else if (d === "week") [from, to] = [id, isoOf(Date.parse(`${id}T00:00:00Z`) + 6 * DAY)];
    else if (d === "month") {
      const t = new Date(`${id}T00:00:00Z`);
      [from, to] = [id, isoOf(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1) - DAY)];
    } else if (UUID.test(id)) {
      if (d === "category" || d === "subcategory") lists.categories = [id];
      else if (d === "payee") lists.payees = [id];
      else if (d === "tag") lists.tags = [id];
      else if (d === "account") lists.accounts = [id];
    }
  });
  const q = new URLSearchParams({ from, to });
  for (const [k, v] of Object.entries(lists)) if (v.length) q.set(k, v.join(","));
  return `/transactions?${q.toString()}`;
}

const isCount = (m: string) => m === "count";
const fmt = (m: string, v: string, cur: string, dec: number) => (isCount(m) ? v : moneyText(v, cur, dec));
const num = (m: string, v: string, dec: number) => (isCount(m) ? Number(v) : plot(v, dec));
const csvVal = (m: string, v: string, dec: number): string | number => (isCount(m) ? Number(v) : fromMinor(BigInt(v), dec));

/** Percentage change as text, or null when there is no base to compare with. */
function delta(cur: string, prev: string): string | null {
  const p = BigInt(prev);
  if (p === 0n) return null;
  const pct = Number(((BigInt(cur) - p) * 1000n) / p) / 10;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

/** Renders a report result as the chart type the report was saved with. */
export function ReportChart({ result, chartType, height = 280 }: { result: Result; chartType: ReportChartType; height?: number }) {
  const m0 = result.measures[0] ?? "sum";
  const dims = result.dimensions;

  if (result.rows.length === 0 || (result.rows.length === 1 && result.rows.every((r) => Object.values(r.values).every((v) => v === "0")))) {
    return <p className="py-8 text-center text-sm text-muted-foreground">Nothing matched. Loosen a filter or widen the dates.</p>;
  }
  if (chartType === "table" || (chartType === "heatmap" && !(dims.length === 1 && dims[0] === "day"))) {
    return (
      <>
        {chartType === "heatmap" ? <p className="mb-2 text-xs text-muted-foreground">A heatmap needs the Day dimension alone. Showing a table.</p> : null}
        <ResultTable result={result} />
      </>
    );
  }
  if (chartType === "heatmap") {
    return (
      <CalendarHeatmap
        days={result.rows.filter((r) => r.values[m0] !== "0").map((r) => ({ date: r.keys[0]!.id, amountMinor: r.values[m0]! }))}
        from={result.dateFrom}
        to={result.dateTo}
        currency={result.baseCurrency}
        decimals={result.decimals}
        unit={isCount(m0) ? "count" : "money"}
        caption={`${MEASURE_LABEL[m0]} per day`}
      />
    );
  }
  return <PlotChart result={result} chartType={chartType} height={height} />;
}

function PlotChart({ result, chartType, height }: { result: Result; chartType: "bar" | "line" | "donut"; height: number }) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const { baseCurrency: cur, decimals: dec, dimensions: dims } = result;
  const m0 = result.measures[0] ?? "sum";
  const compare = result.comparison !== "none";

  // x categories and series, each a grid of minor-unit (or count) strings.
  const model = useMemo(() => {
    const labelOf = (keys: { label: string }[]) => keys.map((k) => k.label).join(" / ") || "Total";
    if (chartType === "donut") {
      return { xs: result.rows.map((r) => labelOf(r.keys)), series: [{ name: MEASURE_LABEL[m0]!, vals: result.rows.map((r) => r.values[m0]!) }], rowOf: result.rows.map((_, i) => i) };
    }
    if (dims.length === 2) {
      const xs: string[] = [];
      const ys: string[] = [];
      const cell = new Map<string, string>();
      const totals = new Map<string, bigint>();
      for (const r of result.rows) {
        const x = r.keys[0]!.label;
        const y = r.keys[1]!.label;
        if (!xs.includes(x)) xs.push(x);
        if (!ys.includes(y)) ys.push(y);
        cell.set(`${x}\u0000${y}`, r.values[m0]!);
        totals.set(y, (totals.get(y) ?? 0n) + BigInt(r.values[m0]!));
      }
      const top = [...ys].sort((a, b) => ((totals.get(b) ?? 0n) > (totals.get(a) ?? 0n) ? 1 : -1)).slice(0, 8);
      return { xs, series: top.map((y) => ({ name: y, vals: xs.map((x) => cell.get(`${x}\u0000${y}`) ?? "0") })), rowOf: null };
    }
    const series = [{ name: compare ? "This period" : MEASURE_LABEL[m0]!, vals: result.rows.map((r) => r.values[m0]!) }];
    if (compare) series.push({ name: "Previous", vals: result.rows.map((r) => r.previous?.[m0] ?? "0") });
    return { xs: result.rows.map((r) => labelOf(r.keys)), series, rowOf: result.rows.map((_, i) => i) };
  }, [result, chartType, dims.length, m0, compare]);

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    const tip = { backgroundColor: theme.surface, borderColor: theme.border, textStyle: { color: theme.text } };
    const text = (v: string) => (masked ? MASK : fmt(m0, v, cur, dec));
    if (chartType === "donut") {
      return {
        animation: !reduced,
        aria: { enabled: true },
        tooltip: {
          trigger: "item",
          ...tip,
          formatter: (p: { name: string; percent: number; dataIndex: number }) => `${esc(p.name)}<br/><b>${text(model.series[0]!.vals[p.dataIndex] ?? "0")}</b> (${p.percent}%)`,
        },
        legend: { bottom: 0, type: "scroll", textStyle: axisText },
        series: [
          {
            type: "pie",
            radius: ["52%", "76%"],
            center: ["50%", "44%"],
            itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 4 },
            label: { show: false },
            data: model.xs.map((x, i) => ({
              name: x,
              value: Math.max(0, num(m0, model.series[0]!.vals[i] ?? "0", dec)),
              itemStyle: { color: PALETTE[i % PALETTE.length] },
            })),
          },
        ],
      };
    }
    const stackedBars = chartType === "bar" && dims.length === 2;
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 12, top: 16, bottom: model.series.length > 1 ? 36 : 8, containLabel: true },
      legend: model.series.length > 1 ? { bottom: 0, type: "scroll", textStyle: axisText } : undefined,
      tooltip: {
        trigger: "axis",
        axisPointer: { type: chartType === "bar" ? "shadow" : "line" },
        ...tip,
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0]?.dataIndex ?? -1;
          if (i < 0) return "";
          return `${esc(model.xs[i] ?? "")}<br/>${model.series.map((s) => `${esc(s.name)} <b>${text(s.vals[i] ?? "0")}</b>`).join("<br/>")}`;
        },
      },
      xAxis: { type: "category", data: model.xs, boundaryGap: chartType === "bar", axisLine: { lineStyle: { color: theme.border } }, axisLabel: { ...axisText, hideOverlap: true } },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: theme.border } },
        axisLabel: masked ? { show: false } : { ...axisText, formatter: (v: number) => Intl.NumberFormat("en", { notation: "compact" }).format(v) },
      },
      series: model.series.map((s, i) => {
        const color = compare && dims.length < 2 ? (i === 0 ? theme.primary : theme.muted) : PALETTE[i % PALETTE.length]!;
        return {
          name: s.name,
          type: chartType,
          stack: stackedBars ? "total" : undefined,
          barMaxWidth: 28,
          showSymbol: model.xs.length < 40,
          itemStyle: { color, borderRadius: chartType === "bar" && !stackedBars ? [3, 3, 0, 0] : 0 },
          lineStyle: { color, width: 2 },
          data: s.vals.map((v) => num(m0, v, dec)),
        };
      }),
    };
  }, [theme, reduced, masked, chartType, model, m0, cur, dec, dims.length, compare]);

  const caption = `${MEASURE_LABEL[m0]} by ${dims.map((d) => DIMENSION_LABEL[d]!.toLowerCase()).join(" and ") || "total"}`;
  const headers = ["", ...model.series.map((s) => `${s.name}${isCount(m0) ? "" : ` (${cur})`}`)];
  const rows = model.xs.map((x, i) => [x, ...model.series.map((s) => csvVal(m0, s.vals[i] ?? "0", dec))]);

  const onClick = (params: unknown) => {
    const i = (params as { dataIndex?: number }).dataIndex ?? -1;
    if (i < 0) return;
    if (model.rowOf) {
      const row = result.rows[model.rowOf[i]!];
      if (row) router.push(drillHref(result, row.keys));
    } else {
      // Two dimensions: the clicked bar is (x label, series). Find the row for the first dimension's label.
      const sIdx = (params as { seriesIndex?: number }).seriesIndex ?? 0;
      const row = result.rows.find((r) => r.keys[0]!.label === model.xs[i] && r.keys[1]!.label === model.series[sIdx]?.name);
      if (row) router.push(drillHref(result, row.keys));
    }
  };

  return (
    <ChartShell
      ariaLabel={`${caption}, ${model.xs.length} groups`}
      table={{ caption, headers, rows: masked ? model.xs.map((x) => [x, ...model.series.map(() => MASK)]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={`report-${result.dateFrom}_${result.dateTo}`}
    >
      {option ? <LazyEChart option={option} height={height} onEvents={{ click: onClick }} /> : null}
    </ChartShell>
  );
}

export function ResultTable({ result }: { result: Result }) {
  const { baseCurrency: cur, decimals: dec, dimensions: dims, measures } = result;
  const compare = result.comparison !== "none";
  const m0 = measures[0] ?? "sum";
  const router = useRouter();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;

  const headers = [
    ...dims.map((d) => DIMENSION_LABEL[d]!),
    ...measures.map((m) => MEASURE_LABEL[m]!),
    ...(compare ? measures.map((m) => `${MEASURE_LABEL[m]} (previous)`) : []),
  ];
  const csvRows = result.rows.map((r) => [
    ...r.keys.map((k) => k.label),
    ...measures.map((m) => csvVal(m, r.values[m]!, dec)),
    ...(compare ? measures.map((m) => csvVal(m, r.previous?.[m] ?? "0", dec)) : []),
  ]);
  const cell = (m: string, v: string) => (isCount(m) ? v : <Money minor={v} currency={cur} decimals={dec} />);

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {headers.map((h, i) => (
                <TableHead key={h} className={i >= dims.length ? "text-right" : undefined}>
                  {h}
                </TableHead>
              ))}
              {compare ? <TableHead className="text-right">Change</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.rows.map((r, i) => (
              <TableRow key={i} className="cursor-pointer" onClick={() => router.push(drillHref(result, r.keys))}>
                {r.keys.map((k, j) => (
                  <TableCell key={j}>{k.label}</TableCell>
                ))}
                {measures.map((m) => (
                  <TableCell key={m} className="text-right tabular-nums">
                    {cell(m, r.values[m]!)}
                  </TableCell>
                ))}
                {compare
                  ? measures.map((m) => (
                      <TableCell key={`p${m}`} className="text-right tabular-nums text-muted-foreground">
                        {cell(m, r.previous?.[m] ?? "0")}
                      </TableCell>
                    ))
                  : null}
                {compare ? <TableCell className="text-right tabular-nums">{masked ? "" : (delta(r.values[m0]!, r.previous?.[m0] ?? "0") ?? "n/a")}</TableCell> : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="nw-nodrag flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => downloadCsv(`report-${result.dateFrom}_${result.dateTo}`, { headers, rows: csvRows })}>
          <DownloadIcon /> Export CSV
        </Button>
      </div>
    </div>
  );
}
