"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { DIMENSION_LABEL, MEASURE_LABEL, ReportChart, type ReportChartType } from "@/components/charts/report-chart";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { ReportResult } from "@/server/services/reports";
import { previewReportAction, saveReportAction } from "./actions";

export type PickOption = { id: string; name: string };
export type BuilderOptions = { accounts: PickOption[]; categories: PickOption[]; tags: PickOption[]; projects: PickOption[] };

const DIMENSIONS = ["category", "subcategory", "payee", "tag", "account", "project", "day", "week", "month"] as const;
const MEASURES = ["sum", "count", "avg", "median"] as const;
const CHARTS: { id: ReportChartType; label: string }[] = [
  { id: "bar", label: "Bars" },
  { id: "line", label: "Line" },
  { id: "donut", label: "Donut" },
  { id: "table", label: "Table" },
  { id: "heatmap", label: "Heatmap" },
];
const RANGES = [
  { id: "this_month", label: "This month" },
  { id: "last_month", label: "Last month" },
  { id: "last_30d", label: "Last 30 days" },
  { id: "last_90d", label: "Last 90 days" },
  { id: "ytd", label: "Year to date" },
  { id: "last_12m", label: "Last 12 months" },
  { id: "custom", label: "Custom" },
] as const;
const COMPARISONS = [
  { id: "none", label: "No comparison" },
  { id: "previous_period", label: "Previous period" },
  { id: "year_over_year", label: "Year over year" },
] as const;

const FIELD = "h-9 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

function Chips({ label, options, value, onChange, max }: { label: string; options: { id: string; name: string }[]; value: string[]; onChange: (v: string[]) => void; max?: number }) {
  if (options.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {options.map((o) => {
          const on = value.includes(o.id);
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== o.id) : [...value, o.id].slice(-(max ?? 99)))}
              className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors", on ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted")}
            >
              {o.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Builder({ options }: { options: BuilderOptions }) {
  const router = useRouter();
  const [dimensions, setDimensions] = useState<string[]>(["category"]);
  const [measures, setMeasures] = useState<string[]>(["sum"]);
  const [flow, setFlow] = useState<"expense" | "income">("expense");
  const [range, setRange] = useState<string>("last_90d");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [comparison, setComparison] = useState<string>("none");
  const [chartType, setChartType] = useState<ReportChartType>("bar");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [projectId, setProjectId] = useState("");
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, startSave] = useTransition();
  const seq = useRef(0);

  const definition = {
    dimensions,
    measures,
    flow,
    range,
    ...(range === "custom" ? { dateFrom, dateTo } : {}),
    comparison,
    filters: {
      ...(accountIds.length ? { accountIds } : {}),
      ...(categoryIds.length ? { categoryIds } : {}),
      ...(tagIds.length ? { tagIds } : {}),
      ...(projectId ? { projectId } : {}),
    },
  };
  const key = JSON.stringify(definition);

  // Live preview: re-run (debounced) whenever the definition changes. Stale responses are dropped.
  useEffect(() => {
    if (range === "custom" && (!dateFrom || !dateTo)) return;
    const mine = ++seq.current;
    setBusy(true);
    const t = setTimeout(async () => {
      const r = await previewReportAction(JSON.parse(key));
      if (mine !== seq.current) return;
      setBusy(false);
      if (r.ok) {
        setResult(r.result);
        setError(null);
      } else setError(r.error);
    }, 300);
    return () => clearTimeout(t);
  }, [key, range, dateFrom, dateTo]);

  const toggleDim = (d: string) => setDimensions((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].slice(-2)));
  const toggleMeasure = (m: string) => setMeasures((cur) => (cur.includes(m) ? (cur.length > 1 ? cur.filter((x) => x !== m) : cur) : [...cur, m]));

  const save = () =>
    startSave(async () => {
      setSaveMsg(null);
      const r = await saveReportAction({ name, chartType, definition, shared });
      if (!r.ok) return setSaveMsg(r.error);
      router.push(`/reports/${r.id}`);
    });

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
      <Card className="gap-4 p-4">
        <div className="space-y-1.5">
          <Label>Group by (up to two)</Label>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dimensions">
            {DIMENSIONS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={dimensions.includes(d)}
                onClick={() => toggleDim(d)}
                className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors", dimensions.includes(d) ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted")}
              >
                {DIMENSION_LABEL[d]}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Measures</Label>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Measures">
            {MEASURES.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={measures.includes(m)}
                onClick={() => toggleMeasure(m)}
                className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors", measures.includes(m) ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted")}
              >
                {MEASURE_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="rb-flow">Money</Label>
            <select id="rb-flow" className={cn(FIELD, "w-full")} value={flow} onChange={(e) => setFlow(e.target.value as "expense" | "income")}>
              <option value="expense">Spending</option>
              <option value="income">Income</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rb-range">Dates</Label>
            <select id="rb-range" className={cn(FIELD, "w-full")} value={range} onChange={(e) => setRange(e.target.value)}>
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {range === "custom" ? (
          <div className="grid grid-cols-2 gap-3">
            <Input type="date" aria-label="From" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
            <Input type="date" aria-label="To" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="rb-cmp">Compare with</Label>
          <select id="rb-cmp" className={cn(FIELD, "w-full")} value={comparison} onChange={(e) => setComparison(e.target.value)}>
            {COMPARISONS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <Chips label="Accounts" options={options.accounts} value={accountIds} onChange={setAccountIds} />
        <Chips label="Categories" options={options.categories} value={categoryIds} onChange={setCategoryIds} />
        <Chips label="Tags" options={options.tags} value={tagIds} onChange={setTagIds} />
        {options.projects.length ? (
          <div className="space-y-1.5">
            <Label htmlFor="rb-proj">Project</Label>
            <select id="rb-proj" className={cn(FIELD, "w-full")} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Any</option>
              {options.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </Card>

      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Chart type">
          {CHARTS.map((c) => (
            <Button key={c.id} size="sm" variant={chartType === c.id ? "default" : "outline"} aria-pressed={chartType === c.id} onClick={() => setChartType(c.id)}>
              {c.label}
            </Button>
          ))}
        </div>
        <Card className="min-h-72 gap-2 p-4" aria-busy={busy}>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : result ? (
            <>
              <p className="text-xs text-muted-foreground">
                {result.dateFrom} to {result.dateTo}
                {result.previousRange ? ` vs ${result.previousRange.from} to ${result.previousRange.to}` : ""}
              </p>
              <ReportChart result={result} chartType={chartType} />
            </>
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">Working out the numbers...</p>
          )}
        </Card>
        <Card className="flex-col gap-3 p-4 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="rb-name">Save as</Label>
            <Input id="rb-name" value={name} maxLength={80} placeholder="Eating out, by month" onChange={(e) => setName(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with household
          </label>
          <Button onClick={save} disabled={saving || !name.trim()}>
            Save report
          </Button>
        </Card>
        {saveMsg ? (
          <p role="alert" className="text-sm text-destructive">
            {saveMsg}
          </p>
        ) : null}
      </div>
    </div>
  );
}
