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

export type RankItem = {
  /** Used for drill-down (payee id). Null = no link. */
  id: string | null;
  name: string;
  /** Money minor units, or an integer count when unit is "count". */
  value: string;
};

/** Horizontal ranked bars, biggest first. Click a bar to open that payee's transactions. */
export function BarRank({
  items,
  unit = "money",
  currency,
  decimals,
  caption,
  csvName,
  dateFrom,
  dateTo,
  drillParam = "payees",
  height,
}: {
  items: RankItem[];
  unit?: "money" | "count";
  currency: string;
  decimals: number;
  caption: string;
  csvName: string;
  dateFrom?: string;
  dateTo?: string;
  /** /transactions query param that takes the item id. */
  drillParam?: "payees" | "categories" | "accounts" | "tags";
  height?: number;
}) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const h = height ?? Math.max(120, items.length * 30 + 24);

  const option = useMemo(() => {
    if (!theme) return null;
    const axisText = { color: theme.muted };
    const val = (v: string) => (unit === "count" ? Number(v) : plot(v, decimals));
    const text = (v: string) => (masked ? MASK : unit === "count" ? v : moneyText(v, currency, decimals));
    return {
      animation: !reduced,
      aria: { enabled: true },
      grid: { left: 8, right: 16, top: 4, bottom: 4, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (ps: { dataIndex: number }[]) => {
          const it = items[ps[0]?.dataIndex ?? -1];
          return it ? `${esc(it.name)}<br/><b>${text(it.value)}</b>` : "";
        },
      },
      xAxis: { type: "value", show: false },
      yAxis: {
        type: "category",
        inverse: true,
        data: items.map((i) => i.name),
        axisLine: { lineStyle: { color: theme.border } },
        axisTick: { show: false },
        axisLabel: { ...axisText, width: 110, overflow: "truncate" },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 18,
          itemStyle: { color: theme.primary, borderRadius: [0, 3, 3, 0] },
          label: { show: !masked, position: "right", color: theme.muted, formatter: (p: { dataIndex: number }) => text(items[p.dataIndex]?.value ?? "0") },
          data: items.map((i) => val(i.value)),
        },
      ],
    };
  }, [theme, reduced, masked, items, unit, currency, decimals]);

  const headers = ["Name", unit === "count" ? "Count" : `Amount (${currency})`];
  const rows = items.map((i) => [i.name, unit === "count" ? Number(i.value) : fromMinor(BigInt(i.value), decimals)]);

  return (
    <ChartShell
      ariaLabel={`${caption}, ${items.length} items`}
      table={{ caption, headers, rows: masked ? items.map((i) => [i.name, MASK]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={csvName}
    >
      {option ? (
        <LazyEChart
          option={option}
          height={h}
          onEvents={{
            click: (params) => {
              const it = items[(params as { dataIndex?: number }).dataIndex ?? -1];
              if (!it?.id) return;
              const q = new URLSearchParams({ [drillParam]: it.id });
              if (dateFrom) q.set("from", dateFrom);
              if (dateTo) q.set("to", dateTo);
              router.push(`/transactions?${q.toString()}`);
            },
          }}
        />
      ) : null}
    </ChartShell>
  );
}
