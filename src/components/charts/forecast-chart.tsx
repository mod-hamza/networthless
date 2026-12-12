"use client";

import { useMemo } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, plot } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type ForecastDayProps = { date: string; balance: string; low: string; high: string; negative: boolean };
export type ForecastCompare = { name: string; balances: string[] };

/**
 * Projected balance with a confidence band (about 80%). Days where the projected balance is below zero get red
 * markers. `compare` draws extra lines (scenarios) on the same dates.
 */
export function ForecastChart({
  days,
  compare = [],
  currency,
  decimals,
  height = 300,
}: {
  days: ForecastDayProps[];
  compare?: ForecastCompare[];
  currency: string;
  decimals: number;
  height?: number;
}) {
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    const dates = days.map((d) => d.date);
    const extra = [theme.text, "#E69F00", "#CC79A7", "#56B4E9", "#D55E00"];
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 12, top: 16, bottom: 32, containLabel: true },
      legend: { bottom: 0, textStyle: axisText, data: ["Baseline", ...compare.map((c) => c.name)] },
      tooltip: {
        trigger: "axis",
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0]?.dataIndex ?? -1;
          const d = days[i];
          if (!d) return "";
          const f = (m: string) => (masked ? MASK : moneyText(m, currency, decimals));
          const lines = [`Baseline <b>${f(d.balance)}</b>`, `Range ${f(d.low)} to ${f(d.high)}`];
          for (const c of compare) lines.push(`${esc(c.name)} <b>${f(c.balances[i] ?? "0")}</b>`);
          return `${esc(d.date)}<br/>${lines.join("<br/>")}`;
        },
      },
      xAxis: { type: "category", data: dates, boundaryGap: false, axisLine: { lineStyle: { color: theme.border } }, axisLabel: axisText },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: theme.border } },
        axisLabel: masked
          ? { show: false }
          : { ...axisText, formatter: (v: number) => Intl.NumberFormat("en", { notation: "compact" }).format(v) },
      },
      series: [
        { name: "band-low", type: "line", stack: "band", silent: true, showSymbol: false, lineStyle: { width: 0 }, data: days.map((d) => plot(d.low, decimals)) },
        {
          name: "Range",
          type: "line",
          stack: "band",
          silent: true,
          showSymbol: false,
          lineStyle: { width: 0 },
          areaStyle: { color: theme.primary, opacity: 0.16 },
          data: days.map((d) => plot(BigInt(d.high) - BigInt(d.low), decimals)),
        },
        { name: "Baseline", type: "line", showSymbol: false, lineStyle: { color: theme.primary, width: 2 }, itemStyle: { color: theme.primary }, data: days.map((d) => plot(d.balance, decimals)) },
        ...compare.map((c, i) => ({
          name: c.name,
          type: "line",
          showSymbol: false,
          lineStyle: { color: extra[i % extra.length], width: 2, type: "dashed" },
          itemStyle: { color: extra[i % extra.length] },
          data: c.balances.map((b) => plot(b, decimals)),
        })),
        {
          name: "Below zero",
          type: "line",
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { width: 0 },
          itemStyle: { color: theme.danger },
          data: days.map((d) => (d.negative ? plot(d.balance, decimals) : null)),
        },
      ],
    };
  }, [theme, reduced, masked, days, compare, currency, decimals]);

  const caption = "Projected balance";
  const headers = ["Date", `Balance (${currency})`, `Low (${currency})`, `High (${currency})`, "Below zero", ...compare.map((c) => `${c.name} (${currency})`)];
  const rows = days.map((d, i) => [
    d.date,
    fromMinor(BigInt(d.balance), decimals),
    fromMinor(BigInt(d.low), decimals),
    fromMinor(BigInt(d.high), decimals),
    d.negative ? "yes" : "no",
    ...compare.map((c) => fromMinor(BigInt(c.balances[i] ?? "0"), decimals)),
  ]);
  const negatives = days.filter((d) => d.negative).length;

  return (
    <ChartShell
      ariaLabel={`${caption}, ${days.length} days, ${negatives} below zero`}
      table={{ caption, headers, rows: masked ? days.map((d) => [d.date, MASK, MASK, MASK, d.negative ? "yes" : "no", ...compare.map(() => MASK)]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={`forecast-${days[0]?.date ?? ""}_${days[days.length - 1]?.date ?? ""}`}
    >
      {option ? <LazyEChart option={option} height={height} /> : null}
    </ChartShell>
  );
}
