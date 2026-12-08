"use client";

import { useMemo } from "react";
import { ChartShell } from "@/components/charts/chart-shell";
import { esc, MASK, moneyText, plot } from "@/components/charts/format";
import { LazyEChart } from "@/components/charts/lazy-echart";
import { useChartTheme } from "@/components/charts/theme";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";

export type DayPoint = { date: string; spentMinor: string };

export function DailyBars({ days, currency, decimals }: { days: DayPoint[]; currency: string; decimals: number }) {
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;

  const option = useMemo(() => {
    if (!theme) return null;
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 8, top: 8, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const d = days[ps[0]?.dataIndex ?? -1];
          if (!d) return "";
          return `${esc(d.date)}<br/><b>${masked ? MASK : moneyText(d.spentMinor, currency, decimals)}</b>`;
        },
      },
      xAxis: { type: "category", data: days.map((d) => d.date.slice(5)), axisLabel: { color: theme.muted } },
      yAxis: { type: "value", axisLabel: { show: false }, splitLine: { lineStyle: { color: theme.border } } },
      series: [
        {
          type: "bar",
          data: days.map((d) => ({ value: plot(d.spentMinor, decimals), itemStyle: { color: theme.primary, borderRadius: [4, 4, 0, 0] } })),
        },
      ],
    };
  }, [theme, reduced, masked, days, currency, decimals]);

  const rows = days.map((d) => [d.date, fromMinor(BigInt(d.spentMinor), decimals)]);
  const headers = ["Day", `Spent (${currency})`];
  return (
    <ChartShell
      ariaLabel={`Daily spending, ${days.length} days`}
      table={{ caption: "Daily spending", headers, rows: masked ? days.map((d) => [d.date, MASK]) : rows }}
      csv={{ caption: "Daily spending", headers, rows }}
      csvName="project-daily"
    >
      {option ? <LazyEChart option={option} height={220} /> : null}
    </ChartShell>
  );
}
