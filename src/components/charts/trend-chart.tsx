"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { Button } from "@/components/ui/button";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, PALETTE, plot, safeColor } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type TrendData = {
  granularity: "day" | "week" | "month";
  buckets: string[];
  series: { categoryId: string | null; name: string; color: string | null; values: string[] }[];
};
export type TrendOption = { id: string; name: string };

const DAY = 86_400_000;
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
function bucketEnd(b: string, g: TrendData["granularity"]): string {
  if (g === "day") return b;
  if (g === "week") return iso(utc(b).getTime() + 6 * DAY);
  const d = utc(b);
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - DAY);
}

/**
 * Category trends: one line (or stacked area) per category over time, with a category picker.
 * `loadTrends` is a server action; passing it enables the picker and the month/week switch.
 */
export function TrendChart({
  data,
  options = [],
  initialIds = [],
  loadTrends,
  currency,
  decimals,
  height = 280,
}: {
  data: TrendData;
  /** Top-level categories offered in the picker. */
  options?: TrendOption[];
  initialIds?: string[];
  loadTrends?: (categoryIds: string[], granularity: TrendData["granularity"]) => Promise<TrendData | null>;
  currency: string;
  decimals: number;
  height?: number;
}) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const [cur, setCur] = useState(data);
  const [ids, setIds] = useState<string[]>(initialIds);
  const [stacked, setStacked] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const reload = (nextIds: string[], gran: TrendData["granularity"]) => {
    if (!loadTrends) return;
    setError(null);
    start(async () => {
      const r = await loadTrends(nextIds, gran);
      if (!r) return setError("Could not load trends.");
      setIds(nextIds);
      setCur(r);
    });
  };
  const toggle = (id: string) => reload(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(0, 12), cur.granularity);

  const label = (b: string) => (cur.granularity === "month" ? utc(b).toLocaleDateString("en", { timeZone: "UTC", month: "short", year: "2-digit" }) : b.slice(5));

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 12, top: 16, bottom: 36, containLabel: true },
      legend: { bottom: 0, type: "scroll", textStyle: axisText },
      tooltip: {
        trigger: "axis",
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0]?.dataIndex ?? -1;
          if (i < 0 || !cur.buckets[i]) return "";
          const rows = cur.series.map((s) => `${esc(s.name)} <b>${masked ? MASK : moneyText(s.values[i] ?? "0", currency, decimals)}</b>`);
          return `${esc(cur.buckets[i]!)}<br/>${rows.join("<br/>")}`;
        },
      },
      xAxis: { type: "category", data: cur.buckets.map(label), boundaryGap: false, axisLine: { lineStyle: { color: theme.border } }, axisLabel: axisText },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: theme.border } },
        axisLabel: masked ? { show: false } : { ...axisText, formatter: (v: number) => Intl.NumberFormat("en", { notation: "compact" }).format(v) },
      },
      series: cur.series.map((s, i) => {
        const color = safeColor(s.color, PALETTE[i % PALETTE.length]!);
        return {
          name: s.name,
          type: "line",
          stack: stacked ? "total" : undefined,
          smooth: false,
          showSymbol: cur.buckets.length < 40,
          symbolSize: 5,
          lineStyle: { color, width: 2 },
          itemStyle: { color },
          areaStyle: stacked ? { color, opacity: 0.35 } : undefined,
          emphasis: { focus: "series" },
          data: s.values.map((v) => plot(v, decimals)),
        };
      }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, reduced, masked, cur, stacked, currency, decimals]);

  const caption = "Category trends";
  const headers = ["Period start", ...cur.series.map((s) => `${s.name} (${currency})`)];
  const rows = cur.buckets.map((b, i) => [b, ...cur.series.map((s) => fromMinor(BigInt(s.values[i] ?? "0"), decimals))]);

  return (
    <div className="space-y-3" aria-busy={pending}>
      <div className="nw-nodrag flex flex-wrap items-center gap-2">
        {loadTrends && options.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={ids.includes(o.id)}
                onClick={() => toggle(o.id)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs transition-colors",
                  ids.includes(o.id) ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted",
                )}
              >
                {o.name}
              </button>
            ))}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {loadTrends ? (
            <Button variant="outline" size="sm" onClick={() => reload(ids, cur.granularity === "month" ? "week" : "month")}>
              By {cur.granularity === "month" ? "week" : "month"}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" aria-pressed={stacked} onClick={() => setStacked((s) => !s)}>
            {stacked ? "Lines" : "Stacked"}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <ChartShell
        ariaLabel={`${caption}, ${cur.series.length} categories over ${cur.buckets.length} periods`}
        table={{ caption, headers, rows: masked ? cur.buckets.map((b) => [b, ...cur.series.map(() => MASK)]) : rows }}
        csv={{ caption, headers, rows }}
        csvName={`category-trends-${cur.buckets[0] ?? ""}_${cur.buckets[cur.buckets.length - 1] ?? ""}`}
      >
        {option ? (
          <LazyEChart
            option={option}
            height={height}
            onEvents={{
              click: (params) => {
                const p = params as { dataIndex?: number; seriesIndex?: number };
                const b = cur.buckets[p.dataIndex ?? -1];
                const s = cur.series[p.seriesIndex ?? -1];
                if (!b) return;
                const q = new URLSearchParams({ from: b, to: bucketEnd(b, cur.granularity) });
                if (s?.categoryId) q.set("categories", s.categoryId);
                router.push(`/transactions?${q.toString()}`);
              },
            }}
          />
        ) : null}
      </ChartShell>
    </div>
  );
}
