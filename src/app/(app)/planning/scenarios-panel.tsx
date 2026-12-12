"use client";

import { PlayIcon, PlusIcon, SaveIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ForecastChart } from "@/components/charts/forecast-chart";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareScenariosAction, deleteScenarioAction, runScenarioAction, saveScenarioAction } from "./actions";
import type { Adj, CompareDTO, ScenarioRunDTO, SeriesDTO } from "./dto";
import { Field, fmtDate, HORIZONS, type Horizon, parseMinor } from "./ui";

export type ScenarioDTO = { id: string; name: string; horizonMonths: Horizon; adjustments: Adj[] };
type Opt = { id: string; name: string };

const KINDS = [
  { id: "one_off", label: "One-off income or expense" },
  { id: "category_pct", label: "Change a category's spending by %" },
  { id: "category_fixed", label: "Change a category's spending by an amount" },
  { id: "add_recurring", label: "Add a recurring item" },
  { id: "remove_recurring", label: "Remove a recurring item" },
  { id: "income_change", label: "Change income by %" },
  { id: "extra_debt_payment", label: "Pay extra toward debt" },
  { id: "savings_contribution", label: "Save more each month" },
] as const;
type Kind = (typeof KINDS)[number]["id"];

type Draft = {
  kind: Kind;
  amount: string;
  pct: string;
  date: string;
  accountId: string;
  toAccountId: string;
  categoryId: string;
  templateId: string;
  freq: "weekly" | "monthly" | "yearly";
  monthly: boolean;
};

const EMPTY: Draft = { kind: "one_off", amount: "", pct: "", date: "", accountId: "", toAccountId: "none", categoryId: "", templateId: "", freq: "monthly", monthly: true };

function Delta({ minor, currency, decimals }: { minor: string; currency: string; decimals: number }) {
  const neg = BigInt(minor) < 0n;
  return <Money minor={minor} currency={currency} decimals={decimals} signed className={neg ? "text-destructive" : undefined} />;
}

function SummaryRow({ label, s, delta, currency, decimals }: { label: string; s: SeriesDTO; delta?: string; currency: string; decimals: number }) {
  return (
    <TableRow>
      <TableCell className="font-medium">{label}</TableCell>
      <TableCell className="text-right">
        <Money minor={s.end} currency={currency} decimals={decimals} />
      </TableCell>
      <TableCell className="text-right">{delta ? <Delta minor={delta} currency={currency} decimals={decimals} /> : "-"}</TableCell>
      <TableCell className="text-right">
        <Money minor={s.lowest} currency={currency} decimals={decimals} />
      </TableCell>
      <TableCell className="text-right">{s.firstNegativeDate ? <span className="text-destructive">{fmtDate(s.firstNegativeDate)}</span> : "Never"}</TableCell>
    </TableRow>
  );
}

export function ScenariosPanel({
  baseCurrency,
  baseDecimals,
  saved,
  accounts,
  categories,
  templates,
  debts,
}: {
  baseCurrency: string;
  baseDecimals: number;
  saved: ScenarioDTO[];
  accounts: { id: string; name: string; currency: string }[];
  categories: Opt[];
  templates: Opt[];
  debts: Opt[];
}) {
  const [editingId, setEditingId] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [horizon, setHorizon] = useState<Horizon>(12);
  const [adjs, setAdjs] = useState<Adj[]>([]);
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, accountId: accounts[0]?.id ?? "" });
  const [selected, setSelected] = useState<string[]>([]);
  const [run, setRun] = useState<ScenarioRunDTO | null>(null);
  const [cmp, setCmp] = useState<CompareDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const nameOf = (list: Opt[], id: string) => list.find((o) => o.id === id)?.name ?? "item";
  const acct = (id: string) => accounts.find((a) => a.id === id)?.name ?? "account";
  const money = (minor: string) => <Money minor={minor} currency={baseCurrency} decimals={baseDecimals} signed />;

  const describe = (a: Adj) => {
    switch (a.type) {
      case "one_off":
        return <>{money(a.amount)} on {fmtDate(a.date)} in {acct(a.accountId)}</>;
      case "category_pct":
        return <>{nameOf(categories, a.categoryId)}: spending {a.pctBps / 100}%</>;
      case "category_fixed":
        return <>{nameOf(categories, a.categoryId)}: about {money((BigInt(a.dailyDelta) * 30n).toString())} a month</>;
      case "add_recurring":
        return <>{money(a.amount)} {a.rule.freq} from {fmtDate(a.rule.start)} in {acct(a.accountId)}</>;
      case "remove_recurring":
        return <>Stop {nameOf(templates, a.sourceId)}</>;
      case "income_change":
        return <>Income {a.pctBps / 100}%</>;
      case "extra_debt_payment":
        return <>Extra {money(a.amount)} {a.monthly ? "monthly" : "once"} from {acct(a.accountId)}, from {fmtDate(a.date)}</>;
      case "savings_contribution":
        return <>Save {money(a.amount)} {a.monthly ? "monthly" : "once"} from {acct(a.accountId)}{a.toAccountId ? ` to ${acct(a.toAccountId)}` : ""}</>;
    }
  };

  const build = (): Adj | string => {
    const m = parseMinor(draft.amount, baseDecimals);
    const bps = Math.round(parseFloat(draft.pct) * 100);
    switch (draft.kind) {
      case "one_off":
        if (!m || !draft.date || !draft.accountId) return "Amount, date and account are required. Use a minus sign for money out.";
        return { type: "one_off", date: draft.date, amount: m, accountId: draft.accountId };
      case "category_pct":
        if (!draft.categoryId || Number.isNaN(bps)) return "Pick a category and a percentage, like -10.";
        return { type: "category_pct", categoryId: draft.categoryId, pctBps: bps };
      case "category_fixed":
        if (!draft.categoryId || !m) return "Pick a category and a monthly amount. Negative cuts spending.";
        return { type: "category_fixed", categoryId: draft.categoryId, dailyDelta: Math.round(Number(m) / 30).toString() };
      case "add_recurring":
        if (!m || !draft.date || !draft.accountId) return "Amount, first date and account are required. Use a minus sign for money out.";
        return { type: "add_recurring", rule: { freq: draft.freq, interval: 1, start: draft.date }, amount: m, accountId: draft.accountId };
      case "remove_recurring":
        if (!draft.templateId) return "Pick a recurring item.";
        return { type: "remove_recurring", sourceId: draft.templateId };
      case "income_change":
        if (Number.isNaN(bps)) return "Enter a percentage, like 5 or -10.";
        return { type: "income_change", pctBps: bps };
      case "extra_debt_payment":
        if (!m || BigInt(m) <= 0n || !draft.date || !draft.accountId) return "Amount, start date and paying account are required.";
        return { type: "extra_debt_payment", accountId: draft.accountId, amount: m, date: draft.date, monthly: draft.monthly };
      case "savings_contribution":
        if (!m || BigInt(m) <= 0n || !draft.date || !draft.accountId) return "Amount, start date and source account are required.";
        return {
          type: "savings_contribution",
          accountId: draft.accountId,
          amount: m,
          date: draft.date,
          monthly: draft.monthly,
          ...(draft.toAccountId !== "none" ? { toAccountId: draft.toAccountId } : {}),
        };
    }
  };

  const addAdj = () => {
    const a = build();
    if (typeof a === "string") return setError(a);
    setError(null);
    setAdjs((l) => [...l, a]);
    setRun(null);
    setDraft((d) => ({ ...d, amount: "", pct: "" }));
  };

  const load = (s: ScenarioDTO) => {
    setEditingId(s.id);
    setName(s.name);
    setHorizon(s.horizonMonths);
    setAdjs(s.adjustments);
    setRun(null);
    setError(null);
  };

  const reset = () => {
    setEditingId(undefined);
    setName("");
    setAdjs([]);
    setRun(null);
    setError(null);
  };

  const preview = () =>
    start(async () => {
      setCmp(null);
      const r = await runScenarioAction({ adjustments: adjs, horizonMonths: horizon });
      if ("error" in r) return setError(r.error);
      setError(null);
      setRun(r.data);
    });

  const save = () =>
    start(async () => {
      if (!name.trim()) return setError("Give the scenario a name.");
      const r = await saveScenarioAction({ id: editingId, name: name.trim(), horizonMonths: horizon, adjustments: adjs });
      if ("error" in r) return setError(r.error);
      setError(null);
      setEditingId(r.data.id);
      toast.success("Scenario saved.");
    });

  const remove = (id: string) =>
    start(async () => {
      const r = await deleteScenarioAction(id);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      if (editingId === id) reset();
      setSelected((s) => s.filter((x) => x !== id));
      toast.success("Scenario deleted.");
    });

  const compare = () =>
    start(async () => {
      setRun(null);
      const r = await compareScenariosAction({ ids: selected, horizonMonths: horizon });
      if ("error" in r) return setError(r.error);
      setError(null);
      setCmp(r.data);
    });

  const needsAccount = ["one_off", "add_recurring", "extra_debt_payment", "savings_contribution"].includes(draft.kind);
  const needsDate = needsAccount;
  const needsMonthly = draft.kind === "extra_debt_payment" || draft.kind === "savings_contribution";

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>Saved</CardTitle>
          <CardDescription>Tick two or more to compare against the baseline.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {saved.length === 0 ? (
            <EmptyState anim="coin-drop" title="No scenarios." body="Build one on the right. Nothing real changes." className="py-4" />
          ) : (
            <ul className="space-y-1">
              {saved.map((s) => (
                <li key={s.id} className="flex items-center gap-2 rounded-md border p-2">
                  <Checkbox
                    aria-label={`Compare ${s.name}`}
                    checked={selected.includes(s.id)}
                    onCheckedChange={(c) => setSelected((l) => (c ? [...l, s.id].slice(-5) : l.filter((x) => x !== s.id)))}
                  />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-sm hover:underline" onClick={() => load(s)}>
                    {s.name}
                    <span className="block text-xs text-muted-foreground">{s.adjustments.length} adjustments</span>
                  </button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} disabled={pending} onClick={() => remove(s.id)}>
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Button variant="outline" className="w-full" disabled={selected.length < 1 || pending} onClick={compare}>
            Compare {selected.length || ""} selected
          </Button>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>{editingId ? "Edit scenario" : "New scenario"}</CardTitle>
            <CardDescription>Adjustments sit on top of the baseline forecast. Amounts are in {baseCurrency}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
              <Field id="sc-name" label="Name">
                <Input id="sc-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Buy the car" />
              </Field>
              <Field id="sc-horizon" label="Horizon">
                <Select value={String(horizon)} onValueChange={(v) => setHorizon(Number(v) as Horizon)}>
                  <SelectTrigger id="sc-horizon" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HORIZONS.map((h) => (
                      <SelectItem key={h} value={String(h)}>
                        {h} months
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            {adjs.length > 0 ? (
              <ul className="space-y-1">
                {adjs.map((a, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-2 text-sm">
                    <span className="min-w-0">{describe(a)}</span>
                    <Button size="icon" variant="ghost" aria-label="Remove adjustment" onClick={() => setAdjs((l) => l.filter((_, j) => j !== i))}>
                      <XIcon />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="space-y-3 rounded-lg border p-3">
              <Field id="ad-kind" label="Add an adjustment">
                <Select value={draft.kind} onValueChange={(v) => set("kind", v as Kind)}>
                  <SelectTrigger id="ad-kind" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KINDS.map((k) => (
                      <SelectItem key={k.id} value={k.id}>
                        {k.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                {draft.kind === "category_pct" || draft.kind === "category_fixed" ? (
                  <Field id="ad-cat" label="Category">
                    <Select value={draft.categoryId} onValueChange={(v) => set("categoryId", v)}>
                      <SelectTrigger id="ad-cat" className="w-full">
                        <SelectValue placeholder="Pick one" />
                      </SelectTrigger>
                      <SelectContent>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {draft.kind === "remove_recurring" ? (
                  <Field id="ad-tpl" label="Recurring item">
                    <Select value={draft.templateId} onValueChange={(v) => set("templateId", v)}>
                      <SelectTrigger id="ad-tpl" className="w-full">
                        <SelectValue placeholder="Pick one" />
                      </SelectTrigger>
                      <SelectContent>
                        {templates.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {draft.kind === "category_pct" || draft.kind === "income_change" ? (
                  <Field id="ad-pct" label="Change (%)" hint="Negative lowers it.">
                    <Input id="ad-pct" inputMode="decimal" value={draft.pct} onChange={(e) => set("pct", e.target.value)} placeholder="-10" />
                  </Field>
                ) : null}
                {["one_off", "category_fixed", "add_recurring", "extra_debt_payment", "savings_contribution"].includes(draft.kind) ? (
                  <Field
                    id="ad-amt"
                    label={draft.kind === "category_fixed" ? "Monthly change" : "Amount"}
                    hint={draft.kind === "one_off" || draft.kind === "add_recurring" ? "Minus sign for money out." : undefined}
                  >
                    <Input id="ad-amt" inputMode="decimal" value={draft.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0.00" />
                  </Field>
                ) : null}
                {needsAccount ? (
                  <Field id="ad-acct" label={draft.kind === "extra_debt_payment" || draft.kind === "savings_contribution" ? "Paid from" : "Account"}>
                    <Select value={draft.accountId} onValueChange={(v) => set("accountId", v)}>
                      <SelectTrigger id="ad-acct" className="w-full">
                        <SelectValue placeholder="Pick one" />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {draft.kind === "savings_contribution" ? (
                  <Field id="ad-to" label="Into">
                    <Select value={draft.toAccountId} onValueChange={(v) => set("toAccountId", v)}>
                      <SelectTrigger id="ad-to" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Nowhere in the forecast</SelectItem>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {needsDate ? (
                  <Field id="ad-date" label={draft.kind === "one_off" ? "Date" : "Starting"}>
                    <Input id="ad-date" type="date" value={draft.date} onChange={(e) => set("date", e.target.value)} />
                  </Field>
                ) : null}
                {draft.kind === "add_recurring" ? (
                  <Field id="ad-freq" label="Repeats">
                    <Select value={draft.freq} onValueChange={(v) => set("freq", v as Draft["freq"])}>
                      <SelectTrigger id="ad-freq" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                        <SelectItem value="yearly">Yearly</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {needsMonthly ? (
                  <div className="flex items-center gap-2 pt-6">
                    <Switch id="ad-monthly" checked={draft.monthly} onCheckedChange={(c) => set("monthly", c)} />
                    <label htmlFor="ad-monthly" className="text-sm">
                      Every month
                    </label>
                  </div>
                ) : null}
              </div>
              {draft.kind === "extra_debt_payment" && debts.length === 0 ? <p className="text-xs text-muted-foreground">No cards or loans on file. The payment still leaves the account you pick.</p> : null}
              <Button type="button" variant="secondary" size="sm" onClick={addAdj}>
                <PlusIcon /> Add
              </Button>
            </div>

            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button onClick={preview} disabled={pending || adjs.length === 0}>
                <PlayIcon /> Run
              </Button>
              <Button variant="outline" onClick={save} disabled={pending}>
                <SaveIcon /> Save
              </Button>
              {editingId || adjs.length > 0 ? (
                <Button variant="ghost" onClick={reset}>
                  Start over
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>

        {run ? (
          <Card>
            <CardHeader>
              <CardTitle>Baseline vs scenario</CardTitle>
              <CardDescription>
                {run.endDelta.startsWith("-") ? "Ends lower than baseline by " : "Ends higher than baseline by "}
                <Money minor={run.endDelta.replace("-", "")} currency={run.currency} decimals={run.decimals} />.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ForecastChart days={run.days} compare={[{ name: name.trim() || "Scenario", balances: run.scenario.balances }]} currency={run.currency} decimals={run.decimals} />
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead />
                    <TableHead className="text-right">End balance</TableHead>
                    <TableHead className="text-right">Versus baseline</TableHead>
                    <TableHead className="text-right">Lowest</TableHead>
                    <TableHead className="text-right">First below zero</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <SummaryRow label="Baseline" s={run.baseline} currency={run.currency} decimals={run.decimals} />
                  <SummaryRow label={name.trim() || "Scenario"} s={run.scenario} delta={run.endDelta} currency={run.currency} decimals={run.decimals} />
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ) : null}

        {cmp ? (
          <Card>
            <CardHeader>
              <CardTitle>Side by side</CardTitle>
              <CardDescription>{cmp.horizonMonths} month horizon. Dashed lines are scenarios.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ForecastChart days={cmp.days} compare={cmp.scenarios.map((s) => ({ name: s.name, balances: s.series.balances }))} currency={cmp.currency} decimals={cmp.decimals} />
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead />
                    <TableHead className="text-right">End balance</TableHead>
                    <TableHead className="text-right">Versus baseline</TableHead>
                    <TableHead className="text-right">Lowest</TableHead>
                    <TableHead className="text-right">First below zero</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <SummaryRow label="Baseline" s={cmp.baseline} currency={cmp.currency} decimals={cmp.decimals} />
                  {cmp.scenarios.map((s) => (
                    <SummaryRow key={s.id} label={s.name} s={s.series} delta={s.endDelta} currency={cmp.currency} decimals={cmp.decimals} />
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
