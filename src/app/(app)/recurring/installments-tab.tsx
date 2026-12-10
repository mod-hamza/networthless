"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { createInstallmentAction } from "./actions";
import { formatDay } from "./format";
import { Field, FREQ_OPTIONS, Pick } from "./form-parts";
import type { AccountOpt, PlanDTO } from "./types";

export function InstallmentsTab({
  plans,
  accounts,
  baseCurrency,
  today,
}: {
  plans: PlanDTO[];
  accounts: AccountOpt[];
  baseCurrency: string;
  today: string;
}) {
  const [creating, setCreating] = useState(false);

  const newButton = (
    <Button onClick={() => setCreating(true)} disabled={accounts.length === 0}>
      New plan
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">{newButton}</div>

      {plans.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              anim="check-pop"
              title="No plans. Living in the present, boldly."
              body="Pay-over-time plans show up here with progress and the next payment."
              action={newButton}
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {plans.map((p) => {
            const decimals = isoDecimals(p.currency);
            const pct = p.paymentCount === 0 ? 0 : Math.round((p.paidCount / p.paymentCount) * 100);
            return (
              <Card key={p.id}>
                <CardHeader className="gap-1">
                  <div className="flex items-start justify-between gap-3">
                    <CardTitle className="truncate text-base">{p.name}</CardTitle>
                    <Money minor={p.totalAmount} currency={p.currency} decimals={decimals} className="shrink-0 font-medium" />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {p.paymentCount} payments, {FREQ_OPTIONS.find((f) => f.value === p.frequency)?.label.toLowerCase()}
                    {p.feeAmount ? " · includes fee" : ""}
                  </p>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {p.paidCount} of {p.paymentCount} paid
                      </span>
                      <span>{pct}%</span>
                    </div>
                    <Progress value={pct} aria-label={`${p.name} progress`} />
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <p className="text-xs text-muted-foreground">Remaining</p>
                      <Money minor={p.remainingBalance} currency={p.currency} decimals={decimals} className="font-medium" />
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Next payment</p>
                      {p.nextPayment ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{formatDay(p.nextPayment.dueDate)}</span>
                          <Money minor={p.nextPayment.amount} currency={p.currency} decimals={decimals} />
                        </div>
                      ) : (
                        <Badge variant="outline">Nothing left</Badge>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {creating ? (
        <NewPlanDialog accounts={accounts} baseCurrency={baseCurrency} today={today} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  );
}

function NewPlanDialog({
  accounts,
  baseCurrency,
  today,
  onClose,
}: {
  accounts: AccountOpt[];
  baseCurrency: string;
  today: string;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [total, setTotal] = useState("");
  const [fee, setFee] = useState("");
  const [count, setCount] = useState(6);
  const [frequency, setFrequency] = useState<PlanDTO["frequency"]>("monthly");
  const [firstDate, setFirstDate] = useState(today);
  const [accountId, setAccountId] = useState<string | null>(accounts[0]?.id ?? null);
  const [busy, setBusy] = useState(false);

  const currency = accounts.find((a) => a.id === accountId)?.currency ?? baseCurrency;
  const valid = name.trim() !== "" && total.trim() !== "" && count >= 1 && accountId !== null;

  async function submit() {
    if (!accountId) return;
    setBusy(true);
    const r = await createInstallmentAction({
      name: name.trim(),
      total,
      fee,
      currency,
      paymentCount: count,
      frequency,
      firstDate,
      accountId,
    });
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    toast.success("Plan created. Payments scheduled.");
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New installment plan</DialogTitle>
          <DialogDescription>The total is split evenly. Any rounding lands on the last payment.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field id="ip-name" label="Name">
            <Input id="ip-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="ip-total" label={`Total (${currency})`}>
              <Input id="ip-total" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />
            </Field>
            <Field id="ip-fee" label="Fee (optional)" hint="Added to the first payment.">
              <Input id="ip-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
            </Field>
            <Field id="ip-count" label="Number of payments">
              <Input
                id="ip-count"
                type="number"
                min={1}
                max={600}
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
              />
            </Field>
            <Field id="ip-freq" label="Frequency">
              <Pick
                id="ip-freq"
                value={frequency}
                onChange={(v) => v && setFrequency(v as PlanDTO["frequency"])}
                options={FREQ_OPTIONS}
              />
            </Field>
            <Field id="ip-first" label="First payment">
              <Input id="ip-first" type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} />
            </Field>
            <Field id="ip-account" label="Funding account">
              <Pick
                id="ip-account"
                value={accountId}
                placeholder="Pick an account"
                onChange={setAccountId}
                options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
              />
            </Field>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || !valid}>
            Create plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
