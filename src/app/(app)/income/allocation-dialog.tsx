"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { fromMinor } from "@/lib/money";
import { createAllocationRuleAction, updateAllocationRuleAction } from "./actions";
import {
  buildAllocationInput,
  emptyAllocationForm,
  emptyTarget,
  nextTargetKey,
  type AllocationForm,
  type TargetForm,
} from "./income-model";
import type { RuleItem, SourceItem } from "./income-tabs";

type Option = { id: string; label: string };

export function AllocationDialog({
  open,
  onOpenChange,
  initial,
  sources,
  accounts,
  budgetCategories,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: RuleItem | null;
  sources: SourceItem[];
  accounts: { id: string; label: string; currency: string }[];
  budgetCategories: Option[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {open ? (
          <AllocationEditor
            initial={initial}
            sources={sources}
            accounts={accounts}
            budgetCategories={budgetCategories}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function toForm(r: RuleItem, sources: SourceItem[]): AllocationForm {
  const source = sources.find((s) => s.id === r.incomeSourceId);
  const decimals = source?.decimals ?? 2;
  const targets: TargetForm[] = r.targets
    .filter((t) => t.kind !== "goal")
    .map((t) => ({
      key: nextTargetKey(),
      kind: t.kind === "account" ? "account" : "budget_category",
      targetId: t.targetId,
      mode: t.fixedAmount !== undefined ? "fixed" : "percent",
      value: t.fixedAmount !== undefined ? fromMinor(t.fixedAmount, decimals) : (t.percent ?? ""),
    }));
  return {
    name: r.name,
    incomeSourceId: r.incomeSourceId,
    mode: r.mode,
    enabled: r.enabled,
    targets: targets.length ? targets : [emptyTarget()],
  };
}

function AllocationEditor({
  initial,
  sources,
  accounts,
  budgetCategories,
  onDone,
}: {
  initial: RuleItem | null;
  sources: SourceItem[];
  accounts: { id: string; label: string; currency: string }[];
  budgetCategories: Option[];
  onDone: () => void;
}) {
  const [form, setForm] = useState<AllocationForm>(() =>
    initial ? toForm(initial, sources) : emptyAllocationForm(sources[0]?.id ?? ""),
  );
  const [saving, setSaving] = useState(false);
  const hasGoalTargets = initial?.targets.some((t) => t.kind === "goal") ?? false;

  const source = sources.find((s) => s.id === form.incomeSourceId);
  const currency = source?.currency ?? "";

  const setTarget = (key: string, patch: Partial<TargetForm>) =>
    setForm((f) => ({ ...f, targets: f.targets.map((t) => (t.key === key ? { ...t, ...patch } : t)) }));
  const moveTarget = (index: number, dir: -1 | 1) =>
    setForm((f) => {
      const next = [...f.targets];
      const j = index + dir;
      if (j < 0 || j >= next.length) return f;
      [next[index], next[j]] = [next[j], next[index]];
      return { ...f, targets: next };
    });

  const save = async () => {
    if (hasGoalTargets) return toast.error("This rule has goal targets. Goals are not editable here yet.");
    let input: ReturnType<typeof buildAllocationInput>;
    try {
      input = buildAllocationInput(form, currency);
    } catch (e) {
      return toast.error(e instanceof Error ? e.message : "Check the rule");
    }
    setSaving(true);
    try {
      const res = initial
        ? await updateAllocationRuleAction(initial.id, { name: input.name, mode: input.mode, enabled: input.enabled, targets: input.targets })
        : await createAllocationRuleAction(input);
      if (!res.ok) return toast.error(res.error);
      toast.success(initial ? "Allocation saved" : "Allocation added");
      onDone();
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const targetOptions = (kind: TargetForm["kind"]) => (kind === "account" ? accounts : budgetCategories);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initial ? "Edit allocation rule" : "New allocation rule"}</DialogTitle>
      </DialogHeader>

      {hasGoalTargets ? (
        <p className="text-sm text-destructive">This rule has goal targets. Saving is off until goals can be picked here.</p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="alloc-name">Name</Label>
          <Input id="alloc-name" maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label>Income source</Label>
          <Select value={form.incomeSourceId} onValueChange={(v) => setForm({ ...form, incomeSourceId: v })}>
            <SelectTrigger aria-label="Income source">
              <SelectValue placeholder="Pick a source" />
            </SelectTrigger>
            <SelectContent>
              {sources.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name} ({s.currency})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>When income arrives</Label>
          <Select value={form.mode} onValueChange={(v) => setForm({ ...form, mode: v as AllocationForm["mode"] })}>
            <SelectTrigger aria-label="Mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="confirm">Ask me first</SelectItem>
              <SelectItem value="auto">Apply automatically</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-3 sm:col-span-2">
          <Label htmlFor="alloc-enabled">Enabled</Label>
          <Switch id="alloc-enabled" checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} />
        </div>
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">Targets, in order</p>
          <p className="text-xs text-muted-foreground">Whatever is left goes to Unassigned.</p>
        </div>
        {form.targets.map((t, i) => (
          <div key={t.key} className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-center text-sm tabular-nums text-muted-foreground">{i + 1}</span>
              <Select
                value={t.kind}
                onValueChange={(v) => setTarget(t.key, { kind: v as TargetForm["kind"], targetId: "" })}
              >
                <SelectTrigger aria-label={`Target ${i + 1} kind`} className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="budget_category">Budget category</SelectItem>
                  <SelectItem value="account">Account transfer</SelectItem>
                </SelectContent>
              </Select>
              <div className="ml-auto flex">
                <Button variant="ghost" size="icon" className="size-8" aria-label="Move target up" disabled={i === 0} onClick={() => moveTarget(i, -1)}>
                  <ArrowUp className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label="Move target down"
                  disabled={i === form.targets.length - 1}
                  onClick={() => moveTarget(i, 1)}
                >
                  <ArrowDown className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label="Remove target"
                  disabled={form.targets.length === 1}
                  onClick={() => setForm((f) => ({ ...f, targets: f.targets.filter((x) => x.key !== t.key) }))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>

            <Select value={t.targetId || "__none__"} onValueChange={(v) => setTarget(t.key, { targetId: v === "__none__" ? "" : v })}>
              <SelectTrigger aria-label={`Target ${i + 1}`} className="w-full">
                <SelectValue placeholder="Pick a target" />
              </SelectTrigger>
              <SelectContent>
                {targetOptions(t.kind).length === 0 ? <SelectItem value="__none__">Nothing to pick</SelectItem> : null}
                {targetOptions(t.kind).map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="grid grid-cols-[8rem_1fr] gap-2">
              <Select value={t.mode} onValueChange={(v) => setTarget(t.key, { mode: v as TargetForm["mode"] })}>
                <SelectTrigger aria-label={`Target ${i + 1} amount type`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="fixed">Fixed</SelectItem>
                  <SelectItem value="percent">Percent</SelectItem>
                </SelectContent>
              </Select>
              <div className="relative">
                <Input
                  aria-label={`Target ${i + 1} ${t.mode === "fixed" ? "amount" : "percent"}`}
                  inputMode="decimal"
                  placeholder={t.mode === "fixed" ? `Amount${currency ? ` in ${currency}` : ""}` : "Percent of what is left"}
                  value={t.value}
                  onChange={(e) => setTarget(t.key, { value: e.target.value })}
                />
              </div>
            </div>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={form.targets.length >= 30}
          onClick={() => setForm((f) => ({ ...f, targets: [...f.targets, emptyTarget()] }))}
        >
          <Plus className="size-4" aria-hidden />
          Add target
        </Button>
      </section>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" onClick={save} disabled={saving || hasGoalTargets || sources.length === 0}>
          {saving ? "Saving" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
