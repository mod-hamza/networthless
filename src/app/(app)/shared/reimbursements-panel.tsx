"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fromMinor } from "@/lib/money";
import { candidatesAction, markReimbursableAction, matchReimbursementAction, recentExpensesAction } from "./actions";
import type { CandidateDTO, ExpenseOption, OutstandingDTO } from "./dto";

export function ReimbursementsPanel({ items }: { items: OutstandingDTO[] }) {
  const [matching, setMatching] = useState<OutstandingDTO | null>(null);
  const [marking, setMarking] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex">
        <Button variant="outline" onClick={() => setMarking(true)}>
          Mark an expense reimbursable
        </Button>
      </div>
      {items.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="sad-piggy" title="Nobody owes you a reimbursement." body="Mark a work or trip expense and it will wait here." />
          </CardContent>
        </Card>
      ) : (
        <ul className="divide-y rounded-xl border">
          {items.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{i.description}</p>
                <p className="text-xs text-muted-foreground">{i.date}</p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <Money minor={i.expected} currency={i.currency} decimals={i.decimals} />
                <Button size="sm" variant="outline" onClick={() => setMatching(i)}>
                  Match payment
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <MatchDialog item={matching} onClose={() => setMatching(null)} />
      <MarkDialog open={marking} onClose={() => setMarking(false)} />
    </div>
  );
}

function MatchDialog({ item, onClose }: { item: OutstandingDTO | null; onClose: () => void }) {
  return (
    <Dialog open={item !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent>{item ? <MatchForm key={item.id} item={item} onClose={onClose} /> : null}</DialogContent>
    </Dialog>
  );
}

function MatchForm({ item, onClose }: { item: OutstandingDTO; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [cands, setCands] = useState<CandidateDTO[] | null>(null);
  const [pick, setPick] = useState("");

  useEffect(() => {
    let live = true;
    void candidatesAction(item.currency).then((r) => {
      if (!live) return;
      if (r.error !== undefined) setError(r.error);
      else setCands(r.items);
    });
    return () => {
      live = false;
    };
  }, [item.currency]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await matchReimbursementAction({ transactionId: item.id, incomingTransactionId: pick });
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
        <DialogTitle>Match a payment</DialogTitle>
        <DialogDescription>Pick the incoming transaction that paid back {item.description}.</DialogDescription>
      </DialogHeader>
      <Select value={pick} onValueChange={setPick}>
        <SelectTrigger className="w-full" aria-label="Incoming payment">
          <SelectValue placeholder={cands === null ? "Loading..." : cands.length === 0 ? "No incoming payments" : "Choose a payment"} />
        </SelectTrigger>
        <SelectContent>
          {(cands ?? []).map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.date} {c.description} {fromMinor(BigInt(c.amount), c.decimals)} {c.currency}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="submit" disabled={pending || !pick}>
          {pending ? "Saving..." : "Mark received"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function MarkDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent>{open ? <MarkForm onClose={onClose} /> : null}</DialogContent>
    </Dialog>
  );
}

function MarkForm({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ExpenseOption[] | null>(null);
  const [pick, setPick] = useState("");
  const [expected, setExpected] = useState("");

  useEffect(() => {
    let live = true;
    void recentExpensesAction().then((r) => {
      if (!live) return;
      if (r.error !== undefined) setError(r.error);
      else setItems(r.items);
    });
    return () => {
      live = false;
    };
  }, []);

  function choose(id: string) {
    setPick(id);
    const o = items?.find((x) => x.id === id);
    if (o) setExpected(fromMinor(BigInt(o.amount), o.decimals));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const o = items?.find((x) => x.id === pick);
    if (!o) return;
    setError(null);
    start(async () => {
      const res = await markReimbursableAction({ transactionId: pick, expected, currency: o.currency });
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
        <DialogTitle>Mark reimbursable</DialogTitle>
        <DialogDescription>Choose a recent expense and how much you expect back.</DialogDescription>
      </DialogHeader>
      <Select value={pick} onValueChange={choose}>
        <SelectTrigger className="w-full" aria-label="Expense">
          <SelectValue placeholder={items === null ? "Loading..." : "Choose an expense"} />
        </SelectTrigger>
        <SelectContent>
          {(items ?? []).map((i) => (
            <SelectItem key={i.id} value={i.id}>
              {i.label} ({fromMinor(BigInt(i.amount), i.decimals)} {i.currency})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="space-y-1.5">
        <Label htmlFor="rb-expected">Expected back</Label>
        <Input id="rb-expected" inputMode="decimal" value={expected} onChange={(e) => setExpected(e.target.value)} required />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="submit" disabled={pending || !pick || !expected.trim()}>
          {pending ? "Saving..." : "Mark reimbursable"}
        </Button>
      </DialogFooter>
    </form>
  );
}
