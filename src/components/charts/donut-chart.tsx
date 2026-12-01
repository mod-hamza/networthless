"use client";

import { ArrowLeftIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { Button } from "@/components/ui/button";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { fromMinor } from "@/lib/money";
import { ChartShell } from "./chart-shell";
import { esc, MASK, moneyText, PALETTE, plot, safeColor } from "./format";
import { LazyEChart } from "./lazy-echart";
import { useChartTheme } from "./theme";

export type DonutSlice = {
  categoryId: string | null;
  name: string;
  color: string | null;
  amountMinor: string;
  hasChildren: boolean;
};

type Level = { parent: { id: string; name: string }; slices: DonutSlice[] };

export function DonutChart({
  slices,
  currency,
  decimals,
  dateFrom,
  dateTo,
  loadChildren,
  height = 260,
}: {
  slices: DonutSlice[];
  currency: string;
  decimals: number;
  dateFrom: string;
  dateTo: string;
  /** Server action: subcategory spend for a parent category. */
  loadChildren: (parentId: string, dateFrom: string, dateTo: string) => Promise<DonutSlice[] | null>;
  height?: number;
}) {
  const router = useRouter();
  const theme = useChartTheme();
  const reduced = useReducedMotion();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  const [level, setLevel] = useState<Level | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // New data from the server (period change) resets the drill-down.
  const [prevSlices, setPrevSlices] = useState(slices);
  if (prevSlices !== slices) {
    setPrevSlices(slices);
    setLevel(null);
  }

  const current = level?.slices ?? slices;

  const goTransactions = (categoryId: string | null) => {
    const q = new URLSearchParams();
    if (categoryId) q.set("categoryIds", categoryId);
    q.set("dateFrom", dateFrom);
    q.set("dateTo", dateTo);
    router.push(`/transactions?${q.toString()}`);
  };

  const onSlice = (params: unknown) => {
    const idx = (params as { dataIndex?: number }).dataIndex;
    const s = idx === undefined ? undefined : current[idx];
    if (!s) return;
    const isParentOwn = level !== null && s.categoryId === level.parent.id;
    if (s.categoryId && s.hasChildren && !isParentOwn) {
      const id = s.categoryId;
      setError(null);
      start(async () => {
        const kids = await loadChildren(id, dateFrom, dateTo);
        if (!kids) return setError("Could not load subcategories.");
        setLevel({ parent: { id, name: s.name }, slices: kids });
      });
      return;
    }
    goTransactions(s.categoryId);
  };

  const option = useMemo(() => {
    if (!theme) return null;
    return {
      animation: !reduced,
      aria: { enabled: true },
      tooltip: {
        trigger: "item",
        backgroundColor: theme.surface,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: (p: { name: string; percent: number; dataIndex: number }) => {
          const s = current[p.dataIndex];
          const amt = masked || !s ? MASK : moneyText(s.amountMinor, currency, decimals);
          return `${esc(p.name)}<br/><b>${amt}</b> (${p.percent}%)`;
        },
      },
      legend: { bottom: 0, type: "scroll", textStyle: { color: theme.muted } },
      series: [
        {
          type: "pie",
          radius: ["52%", "76%"],
          center: ["50%", "44%"],
          itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 4 },
          label: { show: false },
          emphasis: { label: { show: false } },
          data: current.map((s, i) => ({
            name: s.name,
            value: plot(s.amountMinor, decimals),
            itemStyle: { color: safeColor(s.color, PALETTE[i % PALETTE.length]!) },
          })),
        },
      ],
    };
  }, [theme, reduced, masked, current, currency, decimals]);

  const rows = current.map((s) => [s.name, fromMinor(BigInt(s.amountMinor), decimals)]);
  const caption = level ? `Spending in ${level.parent.name}` : "Spending by category";
  const headers = ["Category", `Spent (${currency})`];

  return (
    <ChartShell
      ariaLabel={`${caption}, ${current.length} categories`}
      table={{ caption, headers, rows: masked ? current.map((s) => [s.name, MASK]) : rows }}
      csv={{ caption, headers, rows }}
      csvName={`spending-${dateFrom}_${dateTo}`}
      toolbar={
        level ? (
          <Button variant="outline" size="sm" onClick={() => setLevel(null)}>
            <ArrowLeftIcon /> All categories
          </Button>
        ) : null
      }
    >
      <div className="relative h-full" style={{ minHeight: height }} aria-busy={pending}>
        {level ? <p className="absolute left-0 top-0 z-10 text-xs font-medium text-muted-foreground">{level.parent.name}</p> : null}
        {error ? (
          <p role="alert" className="absolute right-0 top-0 z-10 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        {option ? <LazyEChart option={option} height={height} onEvents={{ click: onSlice }} /> : null}
      </div>
    </ChartShell>
  );
}
