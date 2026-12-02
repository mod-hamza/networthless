"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { periodDates, todayInTz, type WeekStart } from "@/lib/dates";
import { MultiPick } from "./shared";
import type { Lookups } from "./types";
import { LIST_KEYS, csv } from "./url";

type Preset = "all" | "month" | "last-month" | "30d" | "year" | "custom";

function presetRange(preset: Preset, lookups: Lookups): { from: string; to: string } | null {
  const opts = { firstDayOfWeek: lookups.firstDayOfWeek as WeekStart };
  if (preset === "month") return periodDates("month", lookups.tz, opts);
  if (preset === "last-month") return periodDates("month", lookups.tz, { ...opts, offset: -1 });
  if (preset === "year") return periodDates("year", lookups.tz, opts);
  if (preset === "30d") {
    const to = todayInTz(lookups.tz);
    const d = new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 29);
    return { from: d.toISOString().slice(0, 10), to };
  }
  return null;
}

export function useListParams() {
  const router = useRouter();
  const sp = useSearchParams();
  const [pending, start] = useTransition();
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    if (!("page" in patch)) next.delete("page");
    const qs = next.toString();
    start(() => router.push(qs ? `?${qs}` : "?", { scroll: false }));
  };
  return { sp, update, pending };
}

export function FiltersBar({ lookups }: { lookups: Lookups }) {
  const { sp, update } = useListParams();
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";

  const preset: Preset = (() => {
    if (!from && !to) return "all";
    for (const p of ["month", "last-month", "30d", "year"] as const) {
      const r = presetRange(p, lookups);
      if (r && r.from === from && r.to === to) return p;
    }
    return "custom";
  })();

  const [text, setText] = useState(sp.get("q") ?? "");
  const lastQ = useRef(sp.get("q") ?? "");
  useEffect(() => {
    const urlQ = sp.get("q") ?? "";
    if (urlQ !== lastQ.current) {
      lastQ.current = urlQ;
      setText(urlQ);
    }
  }, [sp]);
  useEffect(() => {
    if (text === lastQ.current) return;
    const t = setTimeout(() => {
      lastQ.current = text;
      update({ q: text.trim() || null });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const [min, setMin] = useState(sp.get("min") ?? "");
  const [max, setMax] = useState(sp.get("max") ?? "");

  useEffect(() => {
    setMin(sp.get("min") ?? "");
    setMax(sp.get("max") ?? "");
  }, [sp]);

  const active = LIST_KEYS.some((k) => k !== "sort" && k !== "dir" && k !== "page" && sp.has(k));
  const status = csv(sp.get("status"));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search payee or notes"
            aria-label="Search transactions"
            className="pl-8"
          />
        </div>
        <Select
          value={preset}
          onValueChange={(v) => {
            const r = presetRange(v as Preset, lookups);
            if (v === "all") update({ from: null, to: null });
            else if (r) update({ from: r.from, to: r.to });
            else update({ from: from || todayInTz(lookups.tz), to: to || todayInTz(lookups.tz) });
          }}
        >
          <SelectTrigger className="h-8 w-40" aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All time</SelectItem>
            <SelectItem value="month">This month</SelectItem>
            <SelectItem value="last-month">Last month</SelectItem>
            <SelectItem value="30d">Last 30 days</SelectItem>
            <SelectItem value="year">This year</SelectItem>
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
        {preset === "custom" ? (
          <>
            <Input type="date" value={from} onChange={(e) => update({ from: e.target.value || null })} className="h-8 w-36" aria-label="From date" />
            <Input type="date" value={to} onChange={(e) => update({ to: e.target.value || null })} className="h-8 w-36" aria-label="To date" />
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <MultiPick
          label="Accounts"
          items={lookups.accounts.map((a) => ({ id: a.id, label: a.name }))}
          selected={csv(sp.get("accounts"))}
          onChange={(ids) => update({ accounts: ids.join(",") || null })}
        />
        <MultiPick
          label="Categories"
          items={lookups.categories}
          selected={csv(sp.get("categories"))}
          onChange={(ids) => update({ categories: ids.join(",") || null })}
        />
        <MultiPick
          label="Payees"
          items={lookups.payees.map((p) => ({ id: p.id, label: p.name }))}
          selected={csv(sp.get("payees"))}
          onChange={(ids) => update({ payees: ids.join(",") || null })}
        />
        <MultiPick
          label="Tags"
          items={lookups.tags.map((t) => ({ id: t.id, label: t.name }))}
          selected={csv(sp.get("tags"))}
          onChange={(ids) => update({ tags: ids.join(",") || null })}
        />
        <MultiPick
          label="Status"
          items={[
            { id: "pending", label: "Pending" },
            { id: "cleared", label: "Cleared" },
          ]}
          selected={status}
          onChange={(ids) => update({ status: ids.join(",") || null })}
        />
        <Input
          inputMode="decimal"
          value={min}
          onChange={(e) => setMin(e.target.value)}
          onBlur={() => update({ min: min.trim() || null })}
          onKeyDown={(e) => e.key === "Enter" && update({ min: min.trim() || null })}
          placeholder={`Min ${lookups.base.currency}`}
          aria-label="Minimum amount"
          className="h-8 w-28"
        />
        <Input
          inputMode="decimal"
          value={max}
          onChange={(e) => setMax(e.target.value)}
          onBlur={() => update({ max: max.trim() || null })}
          onKeyDown={(e) => e.key === "Enter" && update({ max: max.trim() || null })}
          placeholder={`Max ${lookups.base.currency}`}
          aria-label="Maximum amount"
          className="h-8 w-28"
        />
        {active ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setText("");
              setMin("");
              setMax("");
              lastQ.current = "";
              update({ from: null, to: null, accounts: null, categories: null, payees: null, tags: null, status: null, min: null, max: null, q: null });
            }}
          >
            <XIcon /> Clear
          </Button>
        ) : null}
      </div>
    </div>
  );
}
