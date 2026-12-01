"use client";

import { useMemo } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type BudgetBarLine = {
  name: string;
  /** allocated + carried in + moves in - moves out */
  budgetMinor: string;
  carriedInMinor: string;
  spentMinor: string;
  availableMinor: string;
  pct: number;
};

export function BudgetBars({
  lines,
  currency,
  decimals,
  periodLabel,
}: {
  lines: BudgetBarLine[];
  currency: string;
  decimals: number;
  periodLabel: string;
}) {
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const height = Math.max(160, lines.length * 38 + 24);

  const option = useMemo(() => {
    if (!theme) return null;
    const rev = [...lines].reverse(); // echarts draws the first category at the bottom
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 44, top: 4, bottom: 4, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "none" },
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const l = rev[ps[0]?.dataIndex ?? -1];
          if (!l) return "";
          const f = (m: string) => (masked ? MASK : moneyText(m, currency, decimals));
          return `${esc(l.name)}<br/>Spent <b>${f(l.spentMinor)}</b> of <b>${f(l.budgetMinor)}</b><br/>Carried in ${f(l.carriedInMinor)}<br/>Left ${f(l.availableMinor)}`;
        },
      },
      xAxis: { type: "value", min: 0, max: 100, show: false },
      yAxis: {
        type: "category",
        data: rev.map((l) => l.name),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: theme.muted, width: 90, overflow: "truncate" },
      },
      series: [
        {
          type: "bar",
          barWidth: 14,
          showBackground: true,
          backgroundStyle: { color: theme.border, borderRadius: 7 },
          label: {
            show: true,
            position: "right",
            color: theme.muted,
            formatter: (p: { dataIndex: number }) => `${rev[p.dataIndex]?.pct ?? 0}%`,
          },
          data: rev.map((l) => ({
            value: Math.min(100, l.pct),
            itemStyle: { color: l.pct > 100 ? theme.danger : theme.primary, borderRadius: 7 },
          })),
        },
      ],
    };
  }, [theme, reduced, masked, lines, currency, decimals]);

  const rows = lines.map((l) => [
    l.name,
    fromMinor(BigInt(l.budgetMinor), decimals),
    fromMinor(BigInt(l.carriedInMinor), decimals),
    fromMinor(BigInt(l.spentMinor), decimals),
    fromMinor(BigInt(l.availableMinor), decimals),
    l.pct,
  ]);
  const headers = ["Category", `Budget (${currency})`, "Carried in", "Spent", "Left", "Percent used"];
  const caption = `Budget vs actual, ${periodLabel}`;

  return (
    <ChartShell
      ariaLabel={`${caption}, ${lines.length} categories`}
      table={{ caption, headers, rows: masked ? lines.map((l) => [l.name, MASK, MASK, MASK, MASK, l.pct]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={`budget-${periodLabel.replace(/\W+/g, "-")}`}
    >
      {option ? <LazyEChart option={option} height={height} /> : null}
    </ChartShell>
  );
}
