"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fromMinor } from "@/lib/money";
import { settleUpAction } from "./actions";
import type { AccountOption, BalanceDTO, ContactDTO } from "./dto";

export function SettleDialog({
  contact,
  accounts,
  onClose,
}: {
  contact: ContactDTO | null;
  accounts: AccountOption[];
  onClose: () => void;
}) {
  return (
    <Dialog open={contact !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent>{contact ? <SettleForm key={contact.id} contact={contact} accounts={accounts} onClose={onClose} /> : null}</DialogContent>
    </Dialog>
  );
}

function SettleForm({ contact, accounts, onClose }: { contact: ContactDTO; accounts: AccountOption[]; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [currency, setCurrency] = useState(contact.balances[0]?.currency ?? "");
  const bal: BalanceDTO | undefined = contact.balances.find((b) => b.currency === currency);
  const [amount, setAmount] = useState(bal ? fromMinor(BigInt(bal.balance) < 0n ? -BigInt(bal.balance) : BigInt(bal.balance), bal.decimals) : "");
  const [accountId, setAccountId] = useState("none");
  const direction = bal && BigInt(bal.balance) < 0n ? "paid" : "received";
  const matching = accounts.filter((a) => a.currency === currency);

  function pickCurrency(c: string) {
    setCurrency(c);
    setAccountId("none");
    const b = contact.balances.find((x) => x.currency === c);
    if (b) setAmount(fromMinor(BigInt(b.balance) < 0n ? -BigInt(b.balance) : BigInt(b.balance), b.decimals));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await settleUpAction({
        contactId: contact.id,
        currency,
        amount,
        direction,
        accountId: accountId === "none" ? null : accountId,
      });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      onClose();
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Settle up with {contact.name}</DialogTitle>
        <DialogDescription>
          {bal ? (
            <>
              {direction === "received" ? "They owe you " : "You owe them "}
              <Money minor={bal.balance.replace("-", "")} currency={bal.currency} decimals={bal.decimals} />. Each currency settles on its own.
            </>
          ) : (
            "Nothing owed right now."
          )}
        </DialogDescription>
      </DialogHeader>

      {contact.balances.length > 1 ? (
        <div className="space-y-1.5">
          <Label>Currency</Label>
          <Select value={currency} onValueChange={pickCurrency}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {contact.balances.map((b) => (
                <SelectItem key={b.currency} value={b.currency}>
                  {b.currency}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="su-amount">Amount ({currency})</Label>
        <Input id="su-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      </div>

      <div className="space-y-1.5">
        <Label>{direction === "received" ? "Deposit into" : "Pay from"} (optional)</Label>
        <Select value={accountId} onValueChange={setAccountId}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Just record it, no transaction</SelectItem>
            {matching.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="submit" disabled={pending || !bal || !amount.trim()}>
          {pending ? "Saving..." : "Settle up"}
        </Button>
      </DialogFooter>
    </form>
  );
}
