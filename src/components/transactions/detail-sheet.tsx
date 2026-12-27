"use client";

import { PlusIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  createRefundAction,
  deleteTransactionAction,
  getTransactionAction,
  restoreTransactionAction,
  saveTransactionAction,
} from "@/app/(app)/transactions/actions";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/skeleton";
import { AttachmentsPanel } from "./attachments-panel";
import { DuplicateBanner } from "./duplicate-banner";
import { Textarea } from "@/components/ui/textarea";
import { format, fromMinor, toMinor } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PayeeCombobox, decimalsFor, type PayeeValue } from "./shared";
import type { LinkedTx, Lookups, SplitDTO, TxDetail } from "./types";
import { cleanDecimal } from "./url";

const NONE = "__none__";

const SOURCE_LABELS: Record<string, string> = {
  manual: "you",
  rule: "a rule",
  learned: "past corrections",
  llm: "AI",
  payee_default: "payee default",
  import: "import",
  agent: "the agent",
};

type SplitForm = { categoryId: string | null; amount: string; note: string };

type Form = {
  date: string;
  amount: string;
  payee: PayeeValue;
  splits: SplitForm[];
  tagIds: string[];
  notes: string;
  status: "draft" | "pending" | "cleared";
  fxRate: string;
};

const abs = (s: string) => (s.startsWith("-") ? s.slice(1) : s);

function toForm(tx: TxDetail, decimals: number): Form {
  return {
    date: tx.date,
    amount: fromMinor(abs(tx.amount), decimals),
    payee: { payeeId: tx.payeeId, payeeName: tx.payeeName ?? "" },
    splits: tx.splits.map((s: SplitDTO) => ({ categoryId: s.categoryId, amount: fromMinor(abs(s.amount), decimals), note: s.note ?? "" })),
    tagIds: tx.tags.map((t) => t.id),
    notes: tx.notes ?? "",
    status: tx.status,
    fxRate: tx.fxRateSource === "manual" ? tx.fxRate : "",
  };
}

function minorOrNull(v: string, decimals: number): bigint | null {
  const d = cleanDecimal(v);
  return d === null ? null : toMinor(d.replace("-", ""), decimals);
}

export function DetailSheet({
  id,
  lookups,
  onOpenChange,
  onOpenOther,
}: {
  id: string | null;
  lookups: Lookups;
  onOpenChange: (open: boolean) => void;
  onOpenOther: (id: string) => void;
}) {
  const router = useRouter();
  const [tx, setTx] = useState<TxDetail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoading(true);
    setError(null);
    setTx(null);
    setForm(null);
    void getTransactionAction(id).then((r) => {
      if (!live) return;
      setLoading(false);
      if ("error" in r) {
        setError(r.error);
        return;
      }
      setTx(r.tx);
      setForm(toForm(r.tx, decimalsFor(lookups, r.tx.accountId, r.tx.currency)));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const decimals = tx ? decimalsFor(lookups, tx.accountId, tx.currency) : 2;
  const isTransfer = tx?.type === "transfer";
  const foreign = tx ? tx.currency !== lookups.base.currency : false;
  const accountName = tx ? (lookups.accounts.find((a) => a.id === tx.accountId)?.name ?? "") : "";

  const sums = useMemo(() => {
    if (!form) return { total: 0n, parts: 0n, ok: false, valid: false };
    const total = minorOrNull(form.amount, decimals);
    const partList = form.splits.map((s) => minorOrNull(s.amount, decimals));
    const valid = total !== null && partList.every((p) => p !== null);
    const parts = partList.reduce<bigint>((a, p) => a + (p ?? 0n), 0n);
    return { total: total ?? 0n, parts, ok: valid && total === parts, valid };
  }, [form, decimals]);

  const patch = (p: Partial<Form>) => setForm((f) => (f ? { ...f, ...p } : f));
  const setSplit = (i: number, p: Partial<SplitForm>) =>
    setForm((f) => (f ? { ...f, splits: f.splits.map((s, j) => (j === i ? { ...s, ...p } : s)) } : f));

  const onAmount = (v: string) => {
    setForm((f) => {
      if (!f) return f;
      const splits = f.splits.length === 1 ? [{ ...f.splits[0], amount: v }] : f.splits;
      return { ...f, amount: v, splits };
    });
  };

  const addSplit = () => {
    if (!form) return;
    const remaining = sums.total - sums.parts;
    patch({ splits: [...form.splits, { categoryId: null, amount: remaining > 0n ? fromMinor(remaining, decimals) : "0", note: "" }] });
  };
  const removeSplit = (i: number) => {
    if (!form || form.splits.length <= 1) return;
    const next = form.splits.filter((_, j) => j !== i);
    patch({ splits: next.length === 1 ? [{ ...next[0], amount: form.amount }] : next });
  };

  const save = () => {
    if (!tx || !form) return;
    setError(null);
    start(async () => {
      const r = await saveTransactionAction({
        id: tx.id,
        date: form.date,
        amount: form.amount,
        ...(form.payee.payeeId || !form.payee.payeeName ? { payeeId: form.payee.payeeId } : { payeeName: form.payee.payeeName }),
        splits: form.splits.map((s) => ({ categoryId: s.categoryId, amount: s.amount, note: s.note.trim() || null })),
        tagIds: form.tagIds,
        notes: form.notes.trim() || null,
        ...(form.status !== "draft" && form.status !== tx.status ? { status: form.status } : {}),
        ...(foreign
          ? form.fxRate.trim()
            ? { fxRate: cleanDecimal(form.fxRate) ?? form.fxRate }
            : tx.fxRateSource === "manual"
              ? { fxRate: null }
              : {}
          : {}),
      });
      if ("error" in r) {
        setError(r.error);
        return;
      }
      if (r.suggestRule && r.payeeName && r.categoryId) {
        const href = `/rules?payee=${encodeURIComponent(r.payeeName)}&category=${encodeURIComponent(r.categoryId)}`;
        toast.success("Transaction saved", {
          description: `You keep putting ${r.payeeName} here. Want a rule?`,
          action: { label: "Create rule", onClick: () => router.push(href) },
        });
      } else {
        toast.success("Transaction saved");
      }
      onOpenChange(false);
      router.refresh();
    });
  };

  const remove = () => {
    if (!tx) return;
    start(async () => {
      const r = await deleteTransactionAction(tx.id);
      if ("error" in r) {
        setError(r.error);
        return;
      }
      onOpenChange(false);
      router.refresh();
      toast("Transaction deleted", {
        action: {
          label: "Undo",
          onClick: () => {
            void restoreTransactionAction(tx.id).then((u) => {
              if ("error" in u) toast.error(u.error);
              else {
                toast.success("Restored");
                router.refresh();
              }
            });
          },
        },
      });
    });
  };

  const refund = () => {
    if (!tx) return;
    start(async () => {
      const r = await createRefundAction(tx.id);
      if ("error" in r) {
        setError(r.error);
        return;
      }
      toast.success("Refund created");
      router.refresh();
      onOpenChange(false);
    });
  };

  const linkRow = (label: string, l: LinkedTx) => (
    <button
      key={`${label}${l.id}`}
      type="button"
      onClick={() => onOpenOther(l.id)}
      className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm hover:bg-secondary"
    >
      <span>
        {label} <span className="text-muted-foreground">{l.date}</span>
      </span>
      <Money minor={l.amount} currency={l.currency} decimals={decimalsFor(lookups, l.accountId, l.currency)} />
    </button>
  );

  const canRefund = tx && tx.type === "expense" && BigInt(tx.amount) < 0n && !tx.refundOfTransactionId;
  const categoriesFor = (current: string | null) => lookups.categories.filter((c) => c.type === (tx && BigInt(tx.amount) > 0n ? "income" : "expense") || c.id === current);

  return (
    <Sheet open={id !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{tx ? (tx.payeeName ?? tx.rawPayee ?? (isTransfer ? "Transfer" : "Transaction")) : "Transaction"}</SheetTitle>
          <SheetDescription>{tx ? `${accountName} · ${tx.currency}` : "Loading details"}</SheetDescription>
        </SheetHeader>
        {loading ? (
          <div className="space-y-3 px-4">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : null}
        {tx && form ? (
          <div className="space-y-5 px-4 pb-6">
            {!isTransfer ? <DuplicateBanner transactionId={tx.id} decimals={decimals} onResolved={() => router.refresh()} /> : null}
            {isTransfer ? <p className="text-sm text-muted-foreground">Transfer legs only allow payee, status, tags and notes edits.</p> : null}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="tx-date">Date</Label>
                <Input id="tx-date" type="date" value={form.date} disabled={isTransfer} onChange={(e) => patch({ date: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tx-amount">Amount ({tx.currency})</Label>
                <Input
                  id="tx-amount"
                  inputMode="decimal"
                  value={form.amount}
                  disabled={isTransfer}
                  onChange={(e) => onAmount(e.target.value)}
                  className={cn(BigInt(tx.amount) < 0n && "text-destructive")}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Payee</Label>
              <PayeeCombobox payees={lookups.payees} value={form.payee} onChange={(payee) => patch({ payee })} />
            </div>

            {!isTransfer ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{form.splits.length > 1 ? "Splits" : "Category"}</Label>
                  <Button type="button" variant="ghost" size="sm" onClick={addSplit}>
                    <PlusIcon /> Split
                  </Button>
                </div>
                {form.splits.map((s, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Select value={s.categoryId ?? NONE} onValueChange={(v) => setSplit(i, { categoryId: v === NONE ? null : v })}>
                      <SelectTrigger className="min-w-0 flex-1" aria-label={`Category ${i + 1}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Uncategorized</SelectItem>
                        {categoriesFor(s.categoryId).map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {form.splits.length > 1 ? (
                      <>
                        <Input
                          inputMode="decimal"
                          value={s.amount}
                          onChange={(e) => setSplit(i, { amount: e.target.value })}
                          className="w-28"
                          aria-label={`Split amount ${i + 1}`}
                        />
                        <Button type="button" variant="ghost" size="icon" aria-label={`Remove split ${i + 1}`} onClick={() => removeSplit(i)}>
                          <XIcon />
                        </Button>
                      </>
                    ) : null}
                  </div>
                ))}
                {form.splits.length === 1 && tx.categorizationSource ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Category set by
                    <Badge variant="outline">{SOURCE_LABELS[tx.categorizationSource] ?? tx.categorizationSource}</Badge>
                    {typeof tx.categorizationConfidence === "number" ? (
                      <span>{Math.round(tx.categorizationConfidence * 100)}% sure</span>
                    ) : null}
                  </p>
                ) : null}
                {form.splits.length > 1 ? (
                  <p className={cn("text-xs", sums.ok ? "text-muted-foreground" : "text-destructive")} role="status">
                    {sums.ok
                      ? "Splits add up."
                      : sums.valid
                        ? `Splits are ${format(sums.parts - sums.total, { code: tx.currency, decimals }, { signDisplay: "exceptZero" })} off the total.`
                        : "Enter a valid amount in every split."}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label>Tags</Label>
              <div className="flex flex-wrap gap-1.5">
                {lookups.tags.length === 0 ? <span className="text-sm text-muted-foreground">No tags yet.</span> : null}
                {lookups.tags.map((t) => {
                  const on = form.tagIds.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => patch({ tagIds: on ? form.tagIds.filter((x) => x !== t.id) : [...form.tagIds, t.id] })}
                    >
                      <Badge variant={on ? "default" : "outline"}>{t.name}</Badge>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select value={form.status} onValueChange={(v) => patch({ status: v as Form["status"] })}>
                  <SelectTrigger aria-label="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="cleared">Cleared</SelectItem>
                    {form.status === "draft" ? (
                      <SelectItem value="draft" disabled>
                        Draft
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>
              {foreign && !isTransfer ? (
                <div className="space-y-1.5">
                  <Label htmlFor="tx-fx">FX rate to {lookups.base.currency}</Label>
                  <Input
                    id="tx-fx"
                    inputMode="decimal"
                    value={form.fxRate}
                    onChange={(e) => patch({ fxRate: e.target.value })}
                    placeholder={`auto (${tx.fxRate})`}
                  />
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tx-notes">Notes</Label>
              <Textarea id="tx-notes" value={form.notes} onChange={(e) => patch({ notes: e.target.value })} rows={3} />
            </div>

            {tx.linked.transferLegs.length + tx.linked.fees.length + tx.linked.refunds.length + (tx.linked.refundOf ? 1 : 0) + (tx.linked.linkedTo ? 1 : 0) > 0 ? (
              <div className="space-y-2">
                <Label>Linked</Label>
                {tx.linked.transferLegs.map((l) => linkRow("Transfer leg", l))}
                {tx.linked.fees.map((l) => linkRow("Fee", l))}
                {tx.linked.linkedTo ? linkRow("Fee for", tx.linked.linkedTo) : null}
                {tx.linked.refundOf ? linkRow("Refund of", tx.linked.refundOf) : null}
                {tx.linked.refunds.map((l) => linkRow("Refund", l))}
              </div>
            ) : null}

            <div className="space-y-2">
              <Label>Attachments</Label>
              <AttachmentsPanel transactionId={tx.id} />
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <Button onClick={save} disabled={pending || (!isTransfer && !sums.ok)}>
                Save
              </Button>
              {canRefund ? (
                <Button variant="outline" onClick={refund} disabled={pending}>
                  <RotateCcwIcon /> Create refund
                </Button>
              ) : null}
              <Button variant="ghost" className="ml-auto text-destructive hover:text-destructive" onClick={remove} disabled={pending}>
                <Trash2Icon /> Delete
              </Button>
            </div>
          </div>
        ) : null}
        {error && !tx && !loading ? (
          <p role="alert" className="px-4 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
