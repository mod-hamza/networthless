"use client";

import { ArrowDownIcon, ArrowUpIcon, SaveIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { DebtChart } from "@/components/charts/debt-chart";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { deleteDebtPlanAction, runDebtAction, saveDebtPlanAction } from "./actions";
import type { DebtRunDTO } from "./dto";
import { Field, fmtDate, monthsText, parseMinor } from "./ui";

export type DebtOption = {
  id: string;
  name: string;
  type: "credit_card" | "loan" | "mortgage";
  currency: string;
  decimals: number;
  owed: string;
  aprBps: number | null;
  paymentAmount: string | null;
};

type Strategy = "snowball" | "avalanche" | "custom";
export type PlanDTO = { id: string; name: string; strategy: Strategy; extraAmount: string; accountIds: string[] };

const STRATEGY_LABEL: Record<Strategy, string> = {
  avalanche: "Avalanche: highest APR first",
  snowball: "Snowball: smallest balance first",
  custom: "Custom order",
};

const MISSING_LABEL = { apr: "an APR", minPayment: "a minimum payment" } as const;

export function DebtPanel({ debts, plans, baseDecimals, baseCurrency }: { debts: DebtOption[]; plans: PlanDTO[]; baseDecimals: number; baseCurrency: string }) {
  const [order, setOrder] = useState<string[]>(debts.map((d) => d.id));
  const [selected, setSelected] = useState<string[]>(debts.map((d) => d.id));
  const [strategy, setStrategy] = useState<Strategy>("avalanche");
  const [extra, setExtra] = useState("");
  const [planId, setPlanId] = useState<string | undefined>();
  const [planName, setPlanName] = useState("");
  const [result, setResult] = useState<DebtRunDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const ids = useMemo(() => order.filter((id) => selected.includes(id)), [order, selected]);
  const extraMinor = extra.trim() === "" ? "0" : parseMinor(extra, baseDecimals);
  const byId = useMemo(() => new Map(debts.map((d) => [d.id, d])), [debts]);

  useEffect(() => {
    if (ids.length === 0 || extraMinor === null) return;
    const t = setTimeout(() => {
      start(async () => {
        const r = await runDebtAction({ strategy, extraAmount: extraMinor, accountIds: ids });
        if ("error" in r) return setError(r.error);
        setError(null);
        setResult(r.data);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [ids, strategy, extraMinor]);

  const move = (id: string, dir: -1 | 1) =>
    setOrder((o) => {
      const i = o.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= o.length) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });

  const loadPlan = (p: PlanDTO) => {
    setPlanId(p.id);
    setPlanName(p.name);
    setStrategy(p.strategy);
    setExtra(p.extraAmount === "0" ? "" : (Number(p.extraAmount) / 10 ** baseDecimals).toFixed(baseDecimals));
    const known = p.accountIds.filter((id) => byId.has(id));
    setSelected(known);
    setOrder([...known, ...debts.map((d) => d.id).filter((id) => !known.includes(id))]);
  };

  const save = () =>
    start(async () => {
      if (!planName.trim()) return setError("Give the plan a name.");
      if (extraMinor === null || ids.length === 0) return setError("Pick at least one debt and a valid extra amount.");
      const r = await saveDebtPlanAction({ id: planId, name: planName.trim(), strategy, extraAmount: extraMinor, accountIds: ids });
      if ("error" in r) return setError(r.error);
      setPlanId(r.data.id);
      setError(null);
      toast.success("Plan saved.");
    });

  const removePlan = (id: string) =>
    start(async () => {
      const r = await deleteDebtPlanAction(id);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      if (planId === id) setPlanId(undefined);
      toast.success("Plan deleted.");
    });

  if (debts.length === 0) {
    return (
      <Card>
        <CardContent>
          <EmptyState anim="check-pop" title="No debts on file." body="Either you are debt-free or the cards are in a drawer. Add credit card or loan accounts to plan a payoff." />
        </CardContent>
      </Card>
    );
  }

  const last = result?.debts.reduce<string | null>((m, d) => (d.payoffDate && (m === null || d.payoffDate > m) ? d.payoffDate : m), null);

  return (
    <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Plan</CardTitle>
            <CardDescription>Minimums on everything, the extra on the target. Freed-up minimums roll over.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field id="dp-strategy" label="Strategy">
              <Select value={strategy} onValueChange={(v) => setStrategy(v as Strategy)}>
                <SelectTrigger id="dp-strategy" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(STRATEGY_LABEL) as Strategy[]).map((s) => (
                    <SelectItem key={s} value={s}>
                      {STRATEGY_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id="dp-extra" label={`Extra each month (${baseCurrency})`} hint={extraMinor === null ? "Enter an amount like 150.00" : undefined}>
              <Input id="dp-extra" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" />
            </Field>
            <ul className="space-y-1" aria-label="Debts in this plan">
              {(strategy === "custom" ? order : debts.map((d) => d.id)).map((id, i, arr) => {
                const d = byId.get(id)!;
                const on = selected.includes(id);
                return (
                  <li key={id} className="flex items-center gap-2 rounded-md border p-2">
                    <Checkbox aria-label={`Include ${d.name}`} checked={on} onCheckedChange={(c) => setSelected((s) => (c ? [...s, id] : s.filter((x) => x !== id)))} />
                    <div className="min-w-0 flex-1 text-sm">
                      <div className="truncate font-medium">{d.name}</div>
                      <div className="text-xs text-muted-foreground">
                        <Money minor={d.owed} currency={d.currency} decimals={d.decimals} /> · {d.aprBps === null ? "No APR" : `${d.aprBps / 100}% APR`}
                      </div>
                    </div>
                    {strategy === "custom" ? (
                      <div className="flex">
                        <Button size="icon" variant="ghost" aria-label={`Move ${d.name} up`} disabled={i === 0} onClick={() => move(id, -1)}>
                          <ArrowUpIcon />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Move ${d.name} down`} disabled={i === arr.length - 1} onClick={() => move(id, 1)}>
                          <ArrowDownIcon />
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Save this plan</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <Input aria-label="Plan name" value={planName} maxLength={80} onChange={(e) => setPlanName(e.target.value)} placeholder="Cards first" />
              <Button variant="outline" onClick={save} disabled={pending}>
                <SaveIcon /> Save
              </Button>
            </div>
            {plans.length > 0 ? (
              <ul className="space-y-1">
                {plans.map((p) => (
                  <li key={p.id} className="flex items-center gap-2 text-sm">
                    <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => loadPlan(p)}>
                      {p.name}
                    </button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${p.name}`} disabled={pending} onClick={() => removePlan(p.id)}>
                      <Trash2Icon />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className={pending ? "space-y-4 opacity-70 transition-opacity" : "space-y-4 transition-opacity"}>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {ids.length === 0 ? (
          <Card>
            <CardContent>
              <EmptyState anim="empty-wallet" title="Pick a debt." body="Tick at least one on the left." />
            </CardContent>
          </Card>
        ) : null}
        {result && result.missing.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>Missing details</CardTitle>
              <CardDescription>The plan cannot guess these. Fill them in on the account.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">
                {result.missing.map((m) => (
                  <li key={m.accountId} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {m.name} needs {m.missing.map((x) => MISSING_LABEL[x]).join(" and ")}.
                    </span>
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/accounts/${m.accountId}`}>Open account</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}

        {result && result.chart ? (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard label="Debt-free" hint={result.months === null ? "Minimums do not clear it" : monthsText(result.months)}>
                {last ? fmtDate(last) : "Not in 100 years"}
              </StatCard>
              <StatCard label="Total interest">
                {result.totalInterest ? <Money minor={result.totalInterest} currency={result.currency} decimals={result.decimals} /> : "-"}
              </StatCard>
              <StatCard
                label="Saved vs minimums"
                hint={result.monthsSaved === null ? "Nothing to compare yet" : `${monthsText(result.monthsSaved)} sooner`}
              >
                {result.interestSaved ? <Money minor={result.interestSaved} currency={result.currency} decimals={result.decimals} /> : "-"}
              </StatCard>
            </div>
            <Card>
              <CardHeader>
                <CardTitle>Payoff dates</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Debt</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                      <TableHead className="text-right">Paid off</TableHead>
                      <TableHead className="text-right">Minimums only</TableHead>
                      <TableHead className="text-right">Interest</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.debts.map((d) => (
                      <TableRow key={d.accountId}>
                        <TableCell>
                          <div className="font-medium">{d.name}</div>
                          <div className="text-xs text-muted-foreground">{d.aprBps / 100}% APR</div>
                          {d.nonAmortizing ? <Badge variant="destructive">Minimum below interest</Badge> : null}
                        </TableCell>
                        <TableCell className="text-right">
                          <Money minor={d.balance} currency={result.currency} decimals={result.decimals} />
                        </TableCell>
                        <TableCell className="text-right">{d.payoffDate ? fmtDate(d.payoffDate) : "Never"}</TableCell>
                        <TableCell className="text-right">{d.baselinePayoffDate ? fmtDate(d.baselinePayoffDate) : "Never"}</TableCell>
                        <TableCell className="text-right">
                          <Money minor={d.totalInterest} currency={result.currency} decimals={result.decimals} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Balance over time</CardTitle>
              </CardHeader>
              <CardContent>
                <DebtChart
                  dates={result.chart.dates}
                  debts={result.chart.debts}
                  planTotal={result.chart.planTotal}
                  baselineTotal={result.chart.baselineTotal}
                  currency={result.currency}
                  decimals={result.decimals}
                />
              </CardContent>
            </Card>
          </>
        ) : null}
      </div>
    </div>
  );
}
