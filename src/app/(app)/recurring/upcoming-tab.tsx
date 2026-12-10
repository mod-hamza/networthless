"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { absDecimal, formatDay, relativeDay, daysBetween } from "./format";
import { Field, Pick } from "./form-parts";
import { confirmOccurrenceAction, editOccurrenceAction, skipOccurrenceAction } from "./actions";
import type { AccountOpt, OccurrenceDTO } from "./types";

type Target = { item: OccurrenceDTO; mode: "confirm" | "edit" };

export function UpcomingTab({
  items,
  accounts,
  today,
}: {
  items: OccurrenceDTO[];
  accounts: AccountOpt[];
  today: string;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const [skipping, setSkipping] = useState<string | null>(null);

  const groups = useMemo(() => {
    const map = new Map<string, OccurrenceDTO[]>();
    for (const i of items) map.set(i.dueDate, [...(map.get(i.dueDate) ?? []), i]);
    return [...map.entries()];
  }, [items]);

  if (items.length === 0) {
    return (
      <Card>
        <CardContent>
          <EmptyState
            anim="check-pop"
            title="Nothing due in 30 days. Enjoy it while it lasts."
            body="Recurring items appear here as their dates come up."
          />
        </CardContent>
      </Card>
    );
  }

  async function skip(item: OccurrenceDTO) {
    setSkipping(item.id);
    const r = await skipOccurrenceAction(item.id);
    setSkipping(null);
    if ("error" in r) toast.error(r.error);
    else toast.success(`Skipped ${item.name} on ${formatDay(item.dueDate)}.`);
  }

  return (
    <div className="space-y-5">
      {groups.map(([date, rows]) => {
        return (
          <section key={date} className="space-y-2">
            <h3 className="text-sm font-medium text-muted-foreground">
              {formatDay(date)} · {relativeDay(daysBetween(date, today))}
            </h3>
            <Card>
              <CardContent className="divide-y p-0">
                {rows.map((r) => {
                  const account = accounts.find((a) => a.id === r.accountId);
                  return (
                    <div key={r.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium">{r.name}</span>
                          {r.postingMode === "auto_post" ? <Badge variant="secondary">auto</Badge> : null}
                          {r.status === "pending_confirm" ? <Badge variant="outline">needs confirm</Badge> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {account?.name ?? "Unknown account"} · {r.type}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
                        <Money
                          minor={r.amount}
                          currency={r.currency}
                          decimals={isoDecimals(r.currency)}
                          signed
                          className="font-medium"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={() => setTarget({ item: r, mode: "confirm" })}>
                            Confirm
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setTarget({ item: r, mode: "edit" })}>
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={skipping === r.id}
                            onClick={() => skip(r)}
                          >
                            Skip
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </section>
        );
      })}
      {target ? (
        <OccurrenceDialog
          key={`${target.mode}-${target.item.id}`}
          target={target}
          today={today}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </div>
  );
}

function OccurrenceDialog({ target, today, onClose }: { target: Target; today: string; onClose: () => void }) {
  const { item, mode } = target;
  const decimals = isoDecimals(item.currency);
  const [amount, setAmount] = useState(absDecimal(item.amount, decimals));
  const [date, setDate] = useState(item.dueDate);
  const [status, setStatus] = useState<"pending" | "cleared">("pending");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    const r =
      mode === "confirm"
        ? await confirmOccurrenceAction({ id: item.id, amount, currency: item.currency, date, status })
        : await editOccurrenceAction({ id: item.id, amount, currency: item.currency, date });
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    toast.success(mode === "confirm" ? "Posted. Money has moved, on paper." : "Occurrence updated.");
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mode === "confirm" ? `Confirm ${item.name}` : `Edit ${item.name}`}</DialogTitle>
          <DialogDescription>
            {relativeDay(daysBetween(item.dueDate, today))}. Changes apply to this occurrence only.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field id="occ-amount" label={`Amount (${item.currency})`}>
            <Input id="occ-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field id="occ-date" label="Date">
            <Input id="occ-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {mode === "confirm" ? (
            <Field id="occ-status" label="Status">
              <Pick
                id="occ-status"
                value={status}
                onChange={(v) => setStatus(v === "cleared" ? "cleared" : "pending")}
                options={[
                  { value: "pending", label: "Pending" },
                  { value: "cleared", label: "Cleared" },
                ]}
              />
            </Field>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy}>
            {mode === "confirm" ? "Confirm" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
