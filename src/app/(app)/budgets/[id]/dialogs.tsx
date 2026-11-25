"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { fromMinor } from "@/lib/money";
import {
  addCategoriesAction,
  moveMoneyAction,
  removeCategoryAction,
  setAllocationAction,
  setCategoryConfigAction,
  suggestAction,
} from "../actions";
import { ROLLOVER_HELP, type CategoryDTO, type StatusDTO } from "../dto";

export type CategoryOption = { id: string; name: string; depth: number };
export type MoveEntry = { id: string; from: string; to: string; amount: string; reason: string };

const UNASSIGNED = "__unassigned";

// ---------------------------------------------------------------------------
// Move money
// ---------------------------------------------------------------------------

export function MoveDialog({
  open,
  onOpenChange,
  status,
  initialFrom,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  status: StatusDTO;
  initialFrom: string | null;
  onMoved: (m: MoveEntry) => void;
}) {
  const envelope = status.method === "envelope";
  const [from, setFrom] = useState(initialFrom ?? (envelope ? UNASSIGNED : ""));
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const nameOf = (id: string) => (id === UNASSIGNED ? "Unassigned" : (status.categories.find((c) => c.categoryId === id)?.name ?? "Unknown"));
  const choices = [...(envelope ? [{ id: UNASSIGNED, name: "Unassigned" }] : []), ...status.categories.map((c) => ({ id: c.categoryId, name: c.name }))];

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await moveMoneyAction({
        budgetId: status.id,
        periodStart: status.period.start,
        fromCategoryId: from === UNASSIGNED ? null : from,
        toCategoryId: to === UNASSIGNED ? null : to,
        amount,
        reason,
      });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      onMoved({ id: res.moveId, from: nameOf(from), to: nameOf(to), amount: res.amountMinor, reason: reason.trim() });
      toast.success("Money moved.");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Move money</DialogTitle>
            <DialogDescription>Shift budget between categories for this period. You can undo it later.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>From</Label>
              <Select value={from} onValueChange={setFrom}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((c) => (
                    <SelectItem key={c.id} value={c.id} disabled={c.id === to}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>To</Label>
              <Select value={to} onValueChange={setTo}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((c) => (
                    <SelectItem key={c.id} value={c.id} disabled={c.id === from}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mv-amount">Amount ({status.currency})</Label>
            <Input id="mv-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mv-reason">Reason</Label>
            <Input id="mv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Optional. Groceries got ambitious." />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={pending || !from || !to || !amount.trim()}>
              {pending ? "Moving..." : "Move"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Add categories
// ---------------------------------------------------------------------------

export function AddCategoriesDialog({
  open,
  onOpenChange,
  budgetId,
  options,
  existing,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  budgetId: string;
  options: CategoryOption[];
  existing: Set<string>;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const available = options.filter((o) => !existing.has(o.id));

  function toggle(id: string, on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function submit() {
    setError(null);
    start(async () => {
      const res = await addCategoriesAction({ budgetId, categoryIds: [...picked] });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      setPicked(new Set());
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add categories</DialogTitle>
          <DialogDescription>Pick the expense categories this budget should watch.</DialogDescription>
        </DialogHeader>
        {available.length === 0 ? (
          <p className="text-sm text-muted-foreground">Every expense category is already in. Impressive coverage.</p>
        ) : (
          <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2">
            {available.map((o) => (
              <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent/50" style={{ paddingLeft: `${0.5 + o.depth * 1.25}rem` }}>
                <Checkbox checked={picked.has(o.id)} onCheckedChange={(v) => toggle(o.id, v === true)} />
                <span>{o.name}</span>
              </label>
            ))}
          </div>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={submit} disabled={pending || picked.size === 0}>
            {pending ? "Adding..." : `Add selected (${picked.size})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Suggest allocations
// ---------------------------------------------------------------------------

type Suggestion = { categoryId: string; name: string; suggested: string };

export function SuggestDialog({ open, onOpenChange, status }: { open: boolean; onOpenChange: (o: boolean) => void; status: StatusDTO }) {
  const [months, setMonths] = useState<3 | 6 | 12>(3);
  const [rows, setRows] = useState<Suggestion[] | null>(null);
  const [applied, setApplied] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function load(m: 3 | 6 | 12) {
    setMonths(m);
    setError(null);
    start(async () => {
      const res = await suggestAction({ budgetId: status.id, months: m });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      setRows(res.suggestions);
      setApplied(new Set());
    });
  }

  function apply(r: Suggestion) {
    start(async () => {
      const res = await setAllocationAction({
        budgetId: status.id,
        categoryId: r.categoryId,
        periodStart: status.period.start,
        amount: fromMinor(r.suggested, status.decimals),
      });
      if (res.error !== undefined) {
        toast.error(res.error);
        return;
      }
      setApplied((prev) => new Set(prev).add(r.categoryId));
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Suggest allocations</DialogTitle>
          <DialogDescription>Average monthly spend per category over a trailing window. Apply sets this period&apos;s allocation.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          {([3, 6, 12] as const).map((m) => (
            <Button key={m} variant={rows && months === m ? "default" : "outline"} size="sm" disabled={pending} onClick={() => load(m)}>
              {m} months
            </Button>
          ))}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {rows ? (
          rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No categories to suggest for. Add some first.</p>
          ) : (
            <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
              {rows.map((r) => (
                <li key={r.categoryId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">{r.name}</span>
                  <span className="flex items-center gap-3">
                    <Money minor={r.suggested} currency={status.currency} decimals={status.decimals} />
                    <Button size="sm" variant="outline" disabled={pending || applied.has(r.categoryId)} onClick={() => apply(r)}>
                      {applied.has(r.categoryId) ? "Applied" : "Apply"}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <p className="text-sm text-muted-foreground">Choose a window to see what history says.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Category config
// ---------------------------------------------------------------------------

export function CategorySheet({ cat, status, onClose }: { cat: CategoryDTO | null; status: StatusDTO; onClose: () => void }) {
  return (
    <Sheet open={cat !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <SheetContent>{cat ? <CategoryForm key={cat.categoryId} cat={cat} status={status} onClose={onClose} /> : null}</SheetContent>
    </Sheet>
  );
}

function CategoryForm({ cat, status, onClose }: { cat: CategoryDTO; status: StatusDTO; onClose: () => void }) {
  const [rollover, setRollover] = useState(cat.rolloverMode);
  const [sinking, setSinking] = useState(cat.sinking !== null);
  const [target, setTarget] = useState(cat.sinking ? fromMinor(cat.sinking.target, status.decimals) : "");
  const [date, setDate] = useState(cat.sinking?.targetDate ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save() {
    setError(null);
    start(async () => {
      const res = await setCategoryConfigAction({
        budgetId: status.id,
        categoryId: cat.categoryId,
        rolloverMode: rollover,
        isSinking: sinking,
        targetAmount: target,
        targetDate: date,
      });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      onClose();
    });
  }

  function remove() {
    start(async () => {
      const res = await removeCategoryAction({ budgetId: status.id, categoryId: cat.categoryId });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      onClose();
    });
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      <SheetHeader className="p-0">
        <SheetTitle>{cat.name}</SheetTitle>
        <SheetDescription>Rollover and sinking fund settings for this budget.</SheetDescription>
      </SheetHeader>

      <div className="space-y-1.5">
        <Label>Rollover</Label>
        <Select value={rollover} onValueChange={(v) => setRollover(v as typeof rollover)}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="reset">Reset</SelectItem>
            <SelectItem value="carry_surplus">Carry surplus</SelectItem>
            <SelectItem value="carry_both">Carry both</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{ROLLOVER_HELP[rollover]}</p>
      </div>

      <div className="flex items-center justify-between gap-3">
        <div>
          <Label htmlFor="sf-toggle">Sinking fund</Label>
          <p className="text-xs text-muted-foreground">Save toward a target by a date. Needs a carry mode, so reset becomes carry surplus.</p>
        </div>
        <Switch id="sf-toggle" checked={sinking} onCheckedChange={setSinking} />
      </div>

      {sinking ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="sf-target">Target amount ({status.currency})</Label>
            <Input id="sf-target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0.00" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sf-date">Target date</Label>
            <Input id="sf-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          {cat.sinking ? (
            <p className="text-sm">
              Suggested per period: <Money minor={cat.sinking.suggested} currency={status.currency} decimals={status.decimals} className="font-medium" />
              <span className="text-muted-foreground"> over {cat.sinking.periodsRemaining} periods</span>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">Save once to see the suggested contribution.</p>
          )}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="mt-auto flex flex-col gap-2">
        <Button onClick={save} disabled={pending}>
          {pending ? "Saving..." : "Save"}
        </Button>
        <Button variant="outline" className="text-destructive" onClick={remove} disabled={pending}>
          Remove from budget
        </Button>
      </div>
    </div>
  );
}
