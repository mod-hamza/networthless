"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { applyAllocationAction, previewAllocationAction, reverseAllocationAction, type PreviewDTO } from "./actions";
import { NONE } from "./income-model";

type Income = { id: string; label: string; amount: string; currency: string; decimals: number };
type RuleOption = { id: string; label: string };

export function AllocationApply({ recentIncome, ruleOptions }: { recentIncome: Income[]; ruleOptions: RuleOption[] }) {
  const [txId, setTxId] = useState("");
  const [ruleId, setRuleId] = useState("");
  const [preview, setPreview] = useState<PreviewDTO | null>(null);
  const [busy, setBusy] = useState(false);

  const picked = recentIncome.find((t) => t.id === txId);
  const ruleArg = ruleId || undefined;

  const doPreview = async () => {
    if (!txId) return toast.error("Pick an income transaction");
    setBusy(true);
    try {
      const res = await previewAllocationAction(txId, ruleArg);
      setPreview(res);
      if (!res.ok) toast.error(res.error);
    } catch {
      toast.error("Preview failed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okMsg: string) => {
    setBusy(true);
    try {
      const res = await fn();
      if (!res.ok) return toast.error(res.error);
      toast.success(okMsg);
      setPreview(null);
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Preview and apply</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <p className="text-sm text-muted-foreground">Income transaction</p>
            <Select value={txId || NONE} onValueChange={(v) => { setTxId(v === NONE ? "" : v); setPreview(null); }}>
              <SelectTrigger aria-label="Income transaction" className="w-full">
                <SelectValue placeholder="Pick a recent income" />
              </SelectTrigger>
              <SelectContent>
                {recentIncome.length === 0 ? <SelectItem value={NONE}>No recent income</SelectItem> : null}
                {recentIncome.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <p className="text-sm text-muted-foreground">Rule</p>
            <Select value={ruleId || NONE} onValueChange={(v) => { setRuleId(v === NONE ? "" : v); setPreview(null); }}>
              <SelectTrigger aria-label="Allocation rule" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Match by income source</SelectItem>
                {ruleOptions.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {picked ? (
          <p className="text-sm">
            Income <Money minor={picked.amount} currency={picked.currency} decimals={picked.decimals} className="font-medium" />
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={doPreview} disabled={busy || !txId}>
            Preview
          </Button>
          <Button
            type="button"
            disabled={busy || !preview || !preview.ok}
            onClick={() => run(() => applyAllocationAction(txId, ruleArg), "Allocation applied")}
          >
            Apply
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !txId}
            onClick={() => run(() => reverseAllocationAction(txId), "Allocation reversed")}
          >
            Reverse
          </Button>
        </div>

        {preview && preview.ok ? <PlanView plan={preview.plan} /> : null}
      </CardContent>
    </Card>
  );
}

function PlanView({ plan }: { plan: Extract<PreviewDTO, { ok: true }>["plan"] }) {
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="text-sm font-medium">{plan.ruleName}</p>
      <ul className="divide-y text-sm">
        {plan.items.map((i, idx) => (
          <li key={idx} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate">{i.label}</p>
              <p className="text-xs text-muted-foreground">
                {i.requested}
                {i.capped ? " (capped at what was left)" : ""}
                {i.skipped ? ` · skipped: ${i.skipped}` : ""}
              </p>
            </div>
            <Money minor={i.amount} currency={plan.currency} decimals={plan.decimals} className="shrink-0" />
          </li>
        ))}
        <li className="flex items-center justify-between gap-3 py-2">
          <p className="text-muted-foreground">Unassigned</p>
          <Money minor={plan.unassigned} currency={plan.currency} decimals={plan.decimals} className="shrink-0" />
        </li>
      </ul>
    </div>
  );
}
