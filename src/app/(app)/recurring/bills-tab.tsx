"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BILL_LABEL, BILL_VARIANT, absDecimal, formatDay, relativeDay } from "./format";
import { createBillAction, markBillPaidAction } from "./actions";
import { Field, Pick } from "./form-parts";
import type { AccountOpt, BillDTO } from "./types";

const REMINDER_CHOICES = [14, 7, 3, 1, 0];

export function BillsTab({ bills, accounts, today }: { bills: BillDTO[]; accounts: AccountOpt[]; today: string }) {
  const [paying, setPaying] = useState<BillDTO | null>(null);
  const [creating, setCreating] = useState(false);

  const newButton = (
    <Button onClick={() => setCreating(true)} disabled={accounts.length === 0}>
      Add bill
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">{newButton}</div>

      {bills.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              anim="sad-piggy"
              title="No bills. The piggy is nervous."
              body="Add a bill with a due date and it will nag you on schedule."
              action={newButton}
            />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="divide-y p-0">
            {bills.map((b) => {
              const decimals = isoDecimals(b.currency);
              const open = b.view !== "paid" && b.view !== "skipped";
              return (
                <div key={b.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{b.name}</span>
                      <Badge
                        variant={BILL_VARIANT[b.view]}
                        className={b.view === "overdue" ? "motion-safe:animate-pulse" : undefined}
                      >
                        {BILL_LABEL[b.view]}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Due {formatDay(b.dueDate)}
                      {open ? ` · ${relativeDay(b.daysUntilDue)}` : ""}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {b.reminderLeadDays.length === 0 ? (
                        <span className="text-xs text-muted-foreground">No reminders</span>
                      ) : (
                        [...b.reminderLeadDays]
                          .sort((x, y) => y - x)
                          .map((d) => (
                            <Badge key={d} variant="outline" className="text-[11px]">
                              {d === 0 ? "On the day" : `${d}d before`}
                            </Badge>
                          ))
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 sm:justify-end">
                    <Money minor={b.amount} currency={b.currency} decimals={decimals} className="font-medium" />
                    {open ? (
                      <Button size="sm" onClick={() => setPaying(b)}>
                        Mark paid
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {paying ? <MarkPaidDialog key={paying.id} bill={paying} accounts={accounts} today={today} onClose={() => setPaying(null)} /> : null}
      {creating ? <CreateBillDialog accounts={accounts} today={today} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function MarkPaidDialog({
  bill,
  accounts,
  today,
  onClose,
}: {
  bill: BillDTO;
  accounts: AccountOpt[];
  today: string;
  onClose: () => void;
}) {
  const decimals = isoDecimals(bill.currency);
  const [mode, setMode] = useState<"create" | "link">("create");
  const [accountId, setAccountId] = useState<string | null>(bill.accountId ?? accounts[0]?.id ?? null);
  const [amount, setAmount] = useState(absDecimal(bill.amount, decimals));
  const [date, setDate] = useState(today);
  const [transactionId, setTransactionId] = useState("");
  const [busy, setBusy] = useState(false);

  const linkMode = mode === "link";
  const canSubmit = linkMode ? transactionId.trim() !== "" : accountId !== null;

  async function submit() {
    setBusy(true);
    const r = await markBillPaidAction(
      linkMode
        ? { billId: bill.id, currency: bill.currency, transactionId: transactionId.trim() }
        : { billId: bill.id, currency: bill.currency, accountId: accountId ?? undefined, amount, date },
    );
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    toast.success(`${bill.name} marked paid.`);
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark {bill.name} paid</DialogTitle>
          <DialogDescription>Link a transaction you already have, or create one now.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-2">
            <Button variant={linkMode ? "outline" : "default"} onClick={() => setMode("create")}>
              Create new
            </Button>
            <Button variant={linkMode ? "default" : "outline"} onClick={() => setMode("link")}>
              Link existing
            </Button>
          </div>
          {linkMode ? (
            <Field id="bill-tx" label="Transaction ID" hint="Paste the ID of the transaction that paid this bill.">
              <Input id="bill-tx" value={transactionId} onChange={(e) => setTransactionId(e.target.value)} className="font-mono text-xs" />
            </Field>
          ) : (
            <>
              <Field id="bill-account" label="Paid from">
                <Pick
                  id="bill-account"
                  value={accountId}
                  placeholder="Pick an account"
                  onChange={setAccountId}
                  options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="bill-amount" label={`Amount (${bill.currency})`}>
                  <Input id="bill-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </Field>
                <Field id="bill-date" label="Date">
                  <Input id="bill-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || !canSubmit}>
            Mark paid
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateBillDialog({ accounts, today, onClose }: { accounts: AccountOpt[]; today: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState<string | null>(accounts[0]?.id ?? null);
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState(today);
  const [reminders, setReminders] = useState<number[]>([7, 3, 1]);
  const [busy, setBusy] = useState(false);

  const account = accounts.find((a) => a.id === accountId);
  const currency = account?.currency ?? "USD";

  function toggle(d: number) {
    setReminders((r) => (r.includes(d) ? r.filter((x) => x !== d) : [...r, d]));
  }

  async function submit() {
    if (!accountId) return;
    setBusy(true);
    const r = await createBillAction({ name: name.trim(), amount, currency, dueDate, accountId, reminderLeadDays: reminders });
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    toast.success("Bill added.");
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add bill</DialogTitle>
          <DialogDescription>A one-off bill with a due date. Recurring bills come from a template.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field id="cb-name" label="Name">
            <Input id="cb-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="cb-amount" label={`Amount (${currency})`}>
              <Input id="cb-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field id="cb-due" label="Due date">
              <Input id="cb-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
          </div>
          <Field id="cb-account" label="Account">
            <Pick
              id="cb-account"
              value={accountId}
              placeholder="Pick an account"
              onChange={setAccountId}
              options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
            />
          </Field>
          <Field id="cb-remind" label="Remind me">
            <div className="flex flex-wrap gap-2">
              {REMINDER_CHOICES.map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant={reminders.includes(d) ? "default" : "outline"}
                  aria-pressed={reminders.includes(d)}
                  onClick={() => toggle(d)}
                >
                  {d === 0 ? "On the day" : `${d} ${d === 1 ? "day" : "days"} before`}
                </Button>
              ))}
            </div>
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || name.trim() === "" || amount.trim() === "" || !accountId}>
            Add bill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
