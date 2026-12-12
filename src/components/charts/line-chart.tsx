"use client";

import { useMemo } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, plot } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type LineSeries = { name: string; values: string[]; tone?: "primary" | "danger" | "text" | "muted" };

/** One or more money series over dates. Values are minor-unit strings. Respects privacy mode and theme. */
export function LineChart({
  dates,
  series,
  currency,
  decimals,
  caption,
  csvName,
  height = 260,
  area = true,
}: {
  dates: string[];
  series: LineSeries[];
  currency: string;
  decimals: number;
  caption: string;
  csvName: string;
  height?: number;
  area?: boolean;
}) {
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    const color = (t: LineSeries["tone"]) => ({ primary: theme.primary, danger: theme.danger, text: theme.text, muted: theme.muted })[t ?? "primary"];
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 12, top: 16, bottom: series.length > 1 ? 32 : 8, containLabel: true },
      legend: series.length > 1 ? { bottom: 0, textStyle: axisText } : undefined,
      tooltip: {
        trigger: "axis",
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0]?.dataIndex ?? -1;
          if (i < 0 || !dates[i]) return "";
          const rows = series.map((s) => `${esc(s.name)} <b>${masked ? MASK : moneyText(s.values[i] ?? "0", currency, decimals)}</b>`);
          return `${esc(dates[i]!)}<br/>${rows.join("<br/>")}`;
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: theme.border } },
        axisLabel: axisText,
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: theme.border } },
        axisLabel: masked
          ? { show: false }
          : { ...axisText, formatter: (v: number) => Intl.NumberFormat("en", { notation: "compact" }).format(v) },
      },
      series: series.map((s) => ({
        name: s.name,
        type: "line",
        smooth: false,
        showSymbol: dates.length < 40,
        symbolSize: 5,
        lineStyle: { color: color(s.tone), width: 2 },
        itemStyle: { color: color(s.tone) },
        areaStyle: area && series.length === 1 ? { color: color(s.tone), opacity: 0.12 } : undefined,
        data: s.values.map((v) => plot(v, decimals)),
      })),
    };
  }, [theme, reduced, masked, dates, series, currency, decimals, area]);

  const headers = ["Date", ...series.map((s) => `${s.name} (${currency})`)];
  const rows = dates.map((d, i) => [d, ...series.map((s) => fromMinor(BigInt(s.values[i] ?? "0"), decimals))]);

  return (
    <ChartShell
      ariaLabel={`${caption}, ${dates.length} points`}
      table={{ caption, headers, rows: masked ? dates.map((d) => [d, ...series.map(() => MASK)]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={csvName}
    >
      {option ? <LazyEChart option={option} height={height} /> : null}
    </ChartShell>
  );
}
