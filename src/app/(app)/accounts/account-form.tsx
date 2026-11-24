"use client";

import { type FormEvent, type ReactNode, useState, useTransition } from "react";
import { toast } from "sonner";
import { celebrate } from "@/components/celebrate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { AccountType } from "@/db/schema/accounts";
import { createAccountAction, updateAccountAction } from "./actions";
import { ACCOUNT_TYPE_OPTIONS, type AccountFormValues, COMMON_CURRENCIES, EMPTY_FORM } from "./shared";

function Field({ id, label, hint, className, children }: { id: string; label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("space-y-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

const nz = (s: string) => (s.trim() === "" ? null : s.trim());
const num = (s: string) => (nz(s) === null ? null : Number(s));

/** Create when no accountId. Edit otherwise (type and currency stay fixed). */
export function AccountForm({
  accountId,
  initial = EMPTY_FORM,
  onDone,
}: {
  accountId?: string;
  initial?: AccountFormValues;
  onDone: () => void;
}) {
  const editing = accountId !== undefined;
  const [v, setV] = useState<AccountFormValues>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = <K extends keyof AccountFormValues>(k: K, val: AccountFormValues[K]) => setV((s) => ({ ...s, [k]: val }));
  const isCard = v.type === "credit_card";
  const isLoan = v.type === "loan" || v.type === "mortgage";
  const hasApr = isCard || isLoan;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ob = nz(v.openingBalance);
    // Type-specific fields send null when not applicable, so the service never rejects them.
    const details = {
      institution: nz(v.institution),
      color: nz(v.color),
      includeInNetWorth: v.includeInNetWorth,
      agentVisible: v.agentVisible,
      openingBalanceDate: nz(v.openingBalanceDate),
      ...(ob ? { openingBalance: ob } : {}),
      apr: hasApr ? nz(v.apr) : null,
      loanTermMonths: isLoan ? num(v.loanTermMonths) : null,
      loanPaymentAmount: isLoan ? nz(v.loanPaymentAmount) : null,
      loanStartDate: isLoan ? nz(v.loanStartDate) : null,
      statementDay: isCard ? num(v.statementDay) : null,
      dueDay: isCard ? num(v.dueDay) : null,
      creditLimit: isCard ? nz(v.creditLimit) : null,
    };
    setError(null);
    start(async () => {
      if (accountId) {
        const r = await updateAccountAction({ id: accountId, name: v.name.trim(), ...details });
        if ("error" in r) return setError(r.error);
        toast.success("Saved.");
        onDone();
        return;
      }
      const r = await createAccountAction({
        name: v.name.trim(),
        type: v.type,
        currency: v.currency.trim().toUpperCase(),
        ...details,
      });
      if ("error" in r) return setError(r.error);
      celebrate("coin");
      toast.success("Account added.");
      onDone();
    });
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ac-name" label="Name" className="sm:col-span-2">
          <Input id="ac-name" value={v.name} onChange={(e) => set("name", e.target.value)} required maxLength={80} />
        </Field>

        <Field id="ac-type" label="Type">
          <Select value={v.type} onValueChange={(x) => set("type", x as AccountType)} disabled={editing}>
            <SelectTrigger id="ac-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ACCOUNT_TYPE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field id="ac-cur" label="Currency" hint="3-letter code. Fixed after creation.">
          <Input
            id="ac-cur"
            list="ac-cur-codes"
            value={v.currency}
            onChange={(e) => set("currency", e.target.value.toUpperCase())}
            maxLength={3}
            required
            disabled={editing}
            autoComplete="off"
          />
          <datalist id="ac-cur-codes">
            {COMMON_CURRENCIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>

        <Field id="ac-ob" label="Opening balance" hint="Negative for money owed, like -250.00.">
          <Input id="ac-ob" inputMode="decimal" placeholder="0.00" value={v.openingBalance} onChange={(e) => set("openingBalance", e.target.value)} />
        </Field>

        <Field id="ac-obd" label="Opening date">
          <Input id="ac-obd" type="date" value={v.openingBalanceDate} onChange={(e) => set("openingBalanceDate", e.target.value)} />
        </Field>

        <Field id="ac-inst" label="Institution">
          <Input id="ac-inst" value={v.institution} onChange={(e) => set("institution", e.target.value)} maxLength={80} />
        </Field>

        <Field id="ac-color" label="Color">
          <Input id="ac-color" type="color" className="h-9 w-20 p-1" value={v.color} onChange={(e) => set("color", e.target.value)} />
        </Field>
      </div>

      {isCard ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ac-stmt" label="Statement day">
            <Input id="ac-stmt" type="number" inputMode="numeric" min={1} max={31} value={v.statementDay} onChange={(e) => set("statementDay", e.target.value)} />
          </Field>
          <Field id="ac-due" label="Due day">
            <Input id="ac-due" type="number" inputMode="numeric" min={1} max={31} value={v.dueDay} onChange={(e) => set("dueDay", e.target.value)} />
          </Field>
          <Field id="ac-limit" label="Credit limit">
            <Input id="ac-limit" inputMode="decimal" placeholder="0.00" value={v.creditLimit} onChange={(e) => set("creditLimit", e.target.value)} />
          </Field>
        </div>
      ) : null}

      {isLoan ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ac-term" label="Term (months)">
            <Input id="ac-term" type="number" inputMode="numeric" min={1} max={1200} value={v.loanTermMonths} onChange={(e) => set("loanTermMonths", e.target.value)} />
          </Field>
          <Field id="ac-pay" label="Payment amount">
            <Input id="ac-pay" inputMode="decimal" placeholder="0.00" value={v.loanPaymentAmount} onChange={(e) => set("loanPaymentAmount", e.target.value)} />
          </Field>
          <Field id="ac-start" label="Start date">
            <Input id="ac-start" type="date" value={v.loanStartDate} onChange={(e) => set("loanStartDate", e.target.value)} />
          </Field>
        </div>
      ) : null}

      {hasApr ? (
        <Field id="ac-apr" label="APR (%)" hint="Annual rate as a percent, like 19.99.">
          <Input id="ac-apr" inputMode="decimal" placeholder="19.99" value={v.apr} onChange={(e) => set("apr", e.target.value)} />
        </Field>
      ) : null}

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <Label htmlFor="ac-nw">Include in net worth</Label>
          <Switch id="ac-nw" checked={v.includeInNetWorth} onCheckedChange={(x) => set("includeInNetWorth", x)} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <Label htmlFor="ac-agent">Visible to the assistant</Label>
          <Switch id="ac-agent" checked={v.agentVisible} onCheckedChange={(x) => set("agentVisible", x)} />
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full sm:w-auto">
        {pending ? "Saving..." : editing ? "Save changes" : "Create account"}
      </Button>
    </form>
  );
}
