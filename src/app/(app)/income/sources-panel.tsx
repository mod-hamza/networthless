"use client";

import { Pencil, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { fromMinor } from "@/lib/money";
import { createSourceAction, deleteSourceAction, updateSourceAction } from "./actions";
import {
  FREQUENCY_LABEL,
  FREQUENCY_OPTIONS,
  NONE,
  buildSourceInput,
  emptySourceForm,
  varianceTone,
  type SourceForm,
} from "./income-model";
import type { SourceItem, VarianceItem } from "./income-tabs";

type Account = { id: string; label: string; currency: string };

export function SourcesPanel({
  sources,
  variance,
  baseCurrency,
  periodLabel,
  accounts,
}: {
  sources: SourceItem[];
  variance: VarianceItem[];
  baseCurrency: string;
  periodLabel: string;
  accounts: Account[];
}) {
  const [editing, setEditing] = useState<SourceItem | null>(null);
  const [creating, setCreating] = useState(false);
  const byId = new Map(variance.map((v) => [v.sourceId, v]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Expected vs received for {periodLabel}.</p>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden />
          Add source
        </Button>
      </div>

      {sources.length === 0 ? (
        <EmptyState
          anim="coin-drop"
          title="No income sources yet"
          body="Add your paycheck or any other regular money in. Variance shows up once it lands."
          action={
            <Button size="sm" onClick={() => setCreating(true)}>
              Add source
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {sources.map((s) => {
            const v = byId.get(s.id);
            return (
              <li key={s.id}>
                <Card className={s.active ? "h-full" : "h-full opacity-60"}>
                  <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
                    <div className="min-w-0">
                      <CardTitle className="truncate text-base">{s.name}</CardTitle>
                      <p className="text-xs text-muted-foreground">{scheduleText(s)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {s.isVariable ? <Badge variant="outline">Variable</Badge> : null}
                      {!s.active ? <Badge variant="secondary">Paused</Badge> : null}
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                        <Pencil className="size-4" />
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent className="grid grid-cols-3 gap-2 text-sm">
                    <Stat label="Expected">
                      {v ? (
                        <Money minor={v.expected} currency={s.currency} decimals={s.decimals} />
                      ) : (
                        <span className="text-muted-foreground">n/a</span>
                      )}
                    </Stat>
                    <Stat label="Received">
                      {v ? (
                        <Money minor={v.received} currency={s.currency} decimals={s.decimals} />
                      ) : (
                        <span className="text-muted-foreground">n/a</span>
                      )}
                    </Stat>
                    <Stat label="Variance">
                      {v ? (
                        <Money
                          minor={v.variance}
                          currency={s.currency}
                          decimals={s.decimals}
                          signed
                          className={varianceTone(v.variance)}
                        />
                      ) : (
                        <span className="text-muted-foreground">n/a</span>
                      )}
                    </Stat>
                    {v && s.isVariable && v.trailingAverage !== null ? (
                      <p className="col-span-3 text-xs text-muted-foreground">
                        Trailing average{" "}
                        <Money minor={v.trailingAverage} currency={s.currency} decimals={s.decimals} className="text-foreground" />
                        {" "}a month
                      </p>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <SourceDialog
        open={creating}
        onOpenChange={setCreating}
        initial={null}
        baseCurrency={baseCurrency}
        accounts={accounts}
      />
      <SourceDialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        initial={editing}
        baseCurrency={baseCurrency}
        accounts={accounts}
      />
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="truncate">{children}</div>
    </div>
  );
}

function scheduleText(s: SourceItem): string {
  const freq = FREQUENCY_LABEL[s.frequency] ?? s.frequency;
  const base = s.intervalCount === 1 ? freq : `Every ${s.intervalCount} ${s.frequency}s`;
  return s.dayOfMonth ? `${base}, day ${s.dayOfMonth}` : base;
}

function SourceDialog({
  open,
  onOpenChange,
  initial,
  baseCurrency,
  accounts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: SourceItem | null;
  baseCurrency: string;
  accounts: Account[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <SourceEditor initial={initial} baseCurrency={baseCurrency} accounts={accounts} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function toForm(s: SourceItem, baseCurrency: string): SourceForm {
  const base = emptySourceForm(baseCurrency);
  return {
    ...base,
    name: s.name,
    expectedAmount: s.expectedAmount === null ? "" : fromMinor(s.expectedAmount, s.decimals),
    currency: s.currency,
    accountId: s.accountId ?? "",
    frequency: s.frequency,
    intervalCount: String(s.intervalCount),
    dayOfMonth: s.dayOfMonth === null ? "" : String(s.dayOfMonth),
    isVariable: s.isVariable,
    active: s.active,
  };
}

function SourceEditor({
  initial,
  baseCurrency,
  accounts,
  onDone,
}: {
  initial: SourceItem | null;
  baseCurrency: string;
  accounts: Account[];
  onDone: () => void;
}) {
  const [form, setForm] = useState<SourceForm>(() => (initial ? toForm(initial, baseCurrency) : emptySourceForm(baseCurrency)));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof SourceForm>(k: K, v: SourceForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    let input: ReturnType<typeof buildSourceInput>;
    try {
      input = buildSourceInput(form);
    } catch (e) {
      return toast.error(e instanceof Error ? e.message : "Check the form");
    }
    setSaving(true);
    try {
      const res = initial ? await updateSourceAction(initial.id, input) : await createSourceAction(input);
      if (!res.ok) return toast.error(res.error);
      toast.success(initial ? "Source saved" : "Source added");
      onDone();
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!initial) return;
    setSaving(true);
    try {
      const res = await deleteSourceAction(initial.id);
      if (!res.ok) return toast.error(res.error);
      toast.success("Source deleted");
      onDone();
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initial ? "Edit income source" : "New income source"}</DialogTitle>
      </DialogHeader>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="src-name">Name</Label>
          <Input id="src-name" maxLength={120} value={form.name} onChange={(e) => set("name", e.target.value)} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="src-amount">Expected amount</Label>
          <Input
            id="src-amount"
            inputMode="decimal"
            placeholder="Optional"
            value={form.expectedAmount}
            onChange={(e) => set("expectedAmount", e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="src-currency">Currency</Label>
          <Input
            id="src-currency"
            maxLength={3}
            value={form.currency}
            onChange={(e) => set("currency", e.target.value.toUpperCase())}
          />
        </div>

        <div className="space-y-1.5">
          <Label>Frequency</Label>
          <Select value={form.frequency} onValueChange={(v) => set("frequency", v as SourceForm["frequency"])}>
            <SelectTrigger aria-label="Frequency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FREQUENCY_OPTIONS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="src-every">Every</Label>
          <Input
            id="src-every"
            inputMode="numeric"
            value={form.intervalCount}
            onChange={(e) => set("intervalCount", e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="src-day">Day of month</Label>
          <Input
            id="src-day"
            inputMode="numeric"
            placeholder="Optional"
            value={form.dayOfMonth}
            onChange={(e) => set("dayOfMonth", e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <Label>Account</Label>
          <Select value={form.accountId || NONE} onValueChange={(v) => set("accountId", v === NONE ? "" : v)}>
            <SelectTrigger aria-label="Account">
              <SelectValue placeholder="Any account" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Any account</SelectItem>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label} ({a.currency})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-3 sm:col-span-2">
          <div>
            <Label htmlFor="src-variable">Variable amount</Label>
            <p className="text-xs text-muted-foreground">Forecast from a trailing average.</p>
          </div>
          <Switch id="src-variable" checked={form.isVariable} onCheckedChange={(v) => set("isVariable", v)} />
        </div>

        <div className="flex items-center justify-between gap-3 sm:col-span-2">
          <Label htmlFor="src-active">Active</Label>
          <Switch id="src-active" checked={form.active} onCheckedChange={(v) => set("active", v)} />
        </div>
      </div>

      <DialogFooter className="gap-2 sm:justify-between">
        {initial ? (
          <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)} disabled={saving}>
            Delete
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? "Saving" : "Save"}
          </Button>
        </div>
      </DialogFooter>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this source?</AlertDialogTitle>
            <AlertDialogDescription>
              Allocation rules that use it stop applying. Past transactions stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
