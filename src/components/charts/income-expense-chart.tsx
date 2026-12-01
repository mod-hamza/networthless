"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, plot } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type IncomeExpensePointProps = { bucket: string; incomeMinor: string; expenseMinor: string; netMinor: string };

const DAY = 86_400_000;
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

function bucketEnd(bucket: string, granularity: "month" | "week"): string {
  if (granularity === "week") return iso(utc(bucket).getTime() + 6 * DAY);
  const d = utc(bucket);
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - DAY);
}

function label(bucket: string, granularity: "month" | "week"): string {
  return utc(bucket).toLocaleDateString("en", {
    timeZone: "UTC",
    month: "short",
    ...(granularity === "week" ? { day: "numeric" } : { year: "2-digit" }),
  });
}

export function IncomeExpenseChart({
  points,
  granularity,
  currency,
  decimals,
  height = 260,
}: {
  points: IncomeExpensePointProps[];
  granularity: "month" | "week";
  currency: string;
  decimals: number;
  height?: number;
}) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 8, top: 16, bottom: 28, containLabel: true },
      legend: { bottom: 0, textStyle: axisText },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const p = points[ps[0]?.dataIndex ?? -1];
          if (!p) return "";
          const f = (m: string) => (masked ? MASK : moneyText(m, currency, decimals));
          return `${esc(label(p.bucket, granularity))}<br/>Income <b>${f(p.incomeMinor)}</b><br/>Expenses <b>${f(p.expenseMinor)}</b><br/>Net <b>${f(p.netMinor)}</b>`;
        },
      },
      xAxis: {
        type: "category",
        data: points.map((p) => label(p.bucket, granularity)),
        axisLine: { lineStyle: { color: theme.border } },
        axisLabel: axisText,
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: theme.border } },
        axisLabel: masked
          ? { show: false }
          : { ...axisText, formatter: (v: number) => Intl.NumberFormat("en", { notation: "compact" }).format(v) },
      },
      series: [
        {
          name: "Income",
          type: "bar",
          barMaxWidth: 28,
          itemStyle: { color: theme.primary, borderRadius: [3, 3, 0, 0] },
          data: points.map((p) => plot(p.incomeMinor, decimals)),
        },
        {
          name: "Expenses",
          type: "bar",
          barMaxWidth: 28,
          itemStyle: { color: theme.danger, borderRadius: [3, 3, 0, 0] },
          data: points.map((p) => plot(p.expenseMinor, decimals)),
        },
        {
          name: "Net",
          type: "line",
          smooth: true,
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { color: theme.text, width: 2 },
          itemStyle: { color: theme.text },
          data: points.map((p) => plot(p.netMinor, decimals)),
        },
      ],
    };
  }, [theme, reduced, masked, points, granularity, currency, decimals]);

  const rows = points.map((p) => [
    p.bucket,
    fromMinor(BigInt(p.incomeMinor), decimals),
    fromMinor(BigInt(p.expenseMinor), decimals),
    fromMinor(BigInt(p.netMinor), decimals),
  ]);
  const headers = ["Period start", `Income (${currency})`, `Expenses (${currency})`, `Net (${currency})`];
  const caption = `Income vs expenses by ${granularity}`;
  const first = points[0]?.bucket ?? "";
  const last = points[points.length - 1]?.bucket ?? "";

  return (
    <ChartShell
      ariaLabel={`${caption}, ${points.length} periods`}
      table={{ caption, headers, rows: masked ? points.map((p) => [p.bucket, MASK, MASK, MASK]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={`income-vs-expenses-${first}_${last}`}
    >
      {option ? (
        <LazyEChart
          option={option}
          height={height}
          onEvents={{
            click: (params) => {
              const p = points[(params as { dataIndex?: number }).dataIndex ?? -1];
              if (!p) return;
              const q = new URLSearchParams({ dateFrom: p.bucket, dateTo: bucketEnd(p.bucket, granularity) });
              router.push(`/transactions?${q.toString()}`);
            },
          }}
        />
      ) : null}
    </ChartShell>
  );
}
