"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, plot } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type HeatmapDay = { date: string; amountMinor: string };

/** The shared echarts bundle does not include calendar parts. Register them once, only when a heatmap mounts. */
let calendarReady: Promise<void> | null = null;
function loadCalendar(): Promise<void> {
  calendarReady ??= Promise.all([import("echarts/core"), import("echarts/charts"), import("echarts/components")]).then(
    ([core, charts, comps]) => {
      core.use([charts.HeatmapChart, comps.CalendarComponent, comps.VisualMapComponent]);
    },
  );
  return calendarReady;
}

/**
 * Calendar heatmap of daily values over a date range. `unit` "money" values are base-currency minor units
 * (masked in privacy mode); "count" values are plain integers. Click a day to open its transactions.
 */
export function CalendarHeatmap({
  days,
  from,
  to,
  currency,
  decimals,
  unit = "money",
  caption = "Daily spending",
  csvName,
  height,
}: {
  days: HeatmapDay[];
  from: string;
  to: string;
  currency: string;
  decimals: number;
  unit?: "money" | "count";
  caption?: string;
  csvName?: string;
  height?: number;
}) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void loadCalendar().then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);

  const value = (m: string) => (unit === "count" ? Number(m) : plot(m, decimals));
  const show = (m: string) => (unit === "count" ? m : moneyText(m, currency, decimals));
  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d.amountMinor])), [days]);
  const months = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / (30.5 * 86_400_000)));
  const h = height ?? Math.min(260, 70 + Math.ceil(months / 12) * 130);

  const option = useMemo(() => {
    if (!theme || !ready) return null;
    const max = Math.max(1, ...days.map((d) => value(d.amountMinor)));
    return {
      animation: !reduced,
      aria: { enabled: true },
      tooltip: {
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (p: { data?: [string, number] }) => {
          const d = p.data?.[0];
          if (!d) return "";
          const m = byDate.get(d);
          return `${esc(d)}<br/><b>${masked ? MASK : m ? show(m) : unit === "count" ? "0" : moneyText("0", currency, decimals)}</b>`;
        },
      },
      visualMap: { show: false, min: 0, max, inRange: { color: [theme.border, theme.primary] } },
      calendar: {
        range: [from, to],
        left: 28,
        right: 8,
        top: 22,
        bottom: 4,
        cellSize: ["auto", 14],
        splitLine: { show: false },
        yearLabel: { show: false },
        monthLabel: { color: theme.muted, nameMap: "en" },
        dayLabel: { color: theme.muted, firstDay: 1, nameMap: "en" },
        itemStyle: { color: theme.border, borderColor: theme.surface, borderWidth: 2, opacity: 0.55 },
      },
      series: [
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          itemStyle: { borderRadius: 2 },
          data: days.map((d) => [d.date, value(d.amountMinor)]),
        },
      ],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, ready, reduced, masked, days, byDate, from, to, currency, decimals, unit]);

  const headers = ["Date", unit === "count" ? "Count" : `Amount (${currency})`];
  const rows = days.map((d) => [d.date, unit === "count" ? Number(d.amountMinor) : fromMinor(BigInt(d.amountMinor), decimals)]);

  return (
    <ChartShell
      ariaLabel={`${caption}, ${days.length} days with activity`}
      table={{ caption, headers, rows: masked ? days.map((d) => [d.date, MASK]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={csvName ?? `heatmap-${from}_${to}`}
    >
      {option ? (
        <LazyEChart
          option={option}
          height={h}
          onEvents={{
            click: (params) => {
              const d = (params as { data?: [string, number] }).data?.[0];
              if (d) router.push(`/transactions?${new URLSearchParams({ from: d, to: d }).toString()}`);
            },
          }}
        />
      ) : null}
    </ChartShell>
  );
}
