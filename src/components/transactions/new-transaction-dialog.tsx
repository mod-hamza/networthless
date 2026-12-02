"use client";

import { ArrowLeftRightIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createTransactionAction, createTransferAction } from "@/app/(app)/transactions/actions";
import { celebrate } from "@/components/celebrate";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { todayInTz } from "@/lib/dates";
import { PayeeCombobox, type PayeeValue } from "./shared";
import type { Lookups } from "./types";

type Kind = "expense" | "income" | "transfer";
const NONE = "__none__";

let celebrated = false;

function AccountSelect({ lookups, value, onChange, label }: { lookups: Lookups; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder="Pick account" />
        </SelectTrigger>
        <SelectContent>
          {lookups.accounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.name} ({a.currency})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function CategorySelect({ lookups, value, onChange, type, label = "Category" }: { lookups: Lookups; value: string; onChange: (v: string) => void; type?: string; label?: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Uncategorized</SelectItem>
          {lookups.categories
            .filter((c) => !type || c.type === type)
            .map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function NewTransactionDialog({ lookups, defaultKind = "expense" }: { lookups: Lookups; defaultKind?: Kind }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>(defaultKind);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const today = todayInTz(lookups.tz);
  const [date, setDate] = useState(today);
  const [accountId, setAccountId] = useState(lookups.accounts[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [payee, setPayee] = useState<PayeeValue>({ payeeId: null, payeeName: "" });
  const [categoryId, setCategoryId] = useState("");
  const [notes, setNotes] = useState("");
  const [toId, setToId] = useState("");
  const [amountTo, setAmountTo] = useState("");
  const [fee, setFee] = useState("");
  const [feeCategory, setFeeCategory] = useState("");

  const from = lookups.accounts.find((a) => a.id === accountId);
  const to = lookups.accounts.find((a) => a.id === toId);
  const crossCurrency = !!from && !!to && from.currency !== to.currency;

  const reset = () => {
    setAmount("");
    setPayee({ payeeId: null, payeeName: "" });
    setCategoryId("");
    setNotes("");
    setAmountTo("");
    setFee("");
    setFeeCategory("");
    setError(null);
    setDate(todayInTz(lookups.tz));
  };

  const submit = () => {
    setError(null);
    start(async () => {
      const r =
        kind === "transfer"
          ? await createTransferAction({
              fromAccountId: accountId,
              toAccountId: toId,
              date,
              amountFrom: amount,
              amountTo: crossCurrency ? amountTo : undefined,
              feeAmount: fee || undefined,
              feeCategoryId: feeCategory || null,
              notes: notes || null,
            })
          : await createTransactionAction({
              type: kind,
              accountId,
              date,
              amount,
              notes: notes || null,
              categoryId: categoryId || null,
              ...(payee.payeeId ? { payeeId: payee.payeeId } : payee.payeeName ? { payeeName: payee.payeeName } : {}),
            });
      if ("error" in r) {
        setError(r.error);
        return;
      }
      toast.success(kind === "transfer" ? "Transfer recorded" : "Transaction saved");
      if (!celebrated) {
        celebrated = true;
        celebrate("coin");
      }
      reset();
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New transaction</DialogTitle>
          <DialogDescription>Record spending, income, or a move between your own accounts.</DialogDescription>
        </DialogHeader>
        <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
          <TabsList className="w-full">
            <TabsTrigger value="expense" className="flex-1">
              Expense
            </TabsTrigger>
            <TabsTrigger value="income" className="flex-1">
              Income
            </TabsTrigger>
            <TabsTrigger value="transfer" className="flex-1">
              <ArrowLeftRightIcon className="mr-1 size-3.5" /> Transfer
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <AccountSelect lookups={lookups} value={accountId} onChange={setAccountId} label={kind === "transfer" ? "From" : "Account"} />
            {kind === "transfer" ? (
              <AccountSelect lookups={lookups} value={toId} onChange={setToId} label="To" />
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="new-date">Date</Label>
                <Input id="new-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            )}
          </div>
          {kind === "transfer" ? (
            <div className="space-y-1.5">
              <Label htmlFor="new-date">Date</Label>
              <Input id="new-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          ) : null}
          <div className={crossCurrency ? "grid grid-cols-2 gap-3" : "grid gap-3"}>
            <div className="space-y-1.5">
              <Label htmlFor="new-amount">Amount{from ? ` (${from.currency})` : ""}</Label>
              <Input id="new-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </div>
            {crossCurrency ? (
              <div className="space-y-1.5">
                <Label htmlFor="new-amount-to">Received ({to?.currency})</Label>
                <Input id="new-amount-to" inputMode="decimal" value={amountTo} onChange={(e) => setAmountTo(e.target.value)} placeholder="0.00" />
              </div>
            ) : null}
          </div>
          {kind === "transfer" ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-fee">Fee (optional)</Label>
                <Input id="new-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0.00" />
              </div>
              {fee.trim() ? <CategorySelect lookups={lookups} value={feeCategory} onChange={setFeeCategory} type="expense" label="Fee category" /> : null}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label>Payee</Label>
                <PayeeCombobox payees={lookups.payees} value={payee} onChange={setPayee} />
              </div>
              <CategorySelect lookups={lookups} value={categoryId} onChange={setCategoryId} type={kind} />
            </>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="new-notes">Notes</Label>
            <Input id="new-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending || !accountId || !amount.trim() || (kind === "transfer" && !toId)}>
            {kind === "transfer" ? "Record transfer" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
