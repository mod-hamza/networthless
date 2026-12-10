"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { absDecimal, ruleFrom, scheduleText } from "./format";
import { saveTemplateAction } from "./actions";
import { Field, FREQ_OPTIONS, Pick, TYPE_OPTIONS, WEEKDAY_OPTIONS } from "./form-parts";
import type { AccountOpt, Opt, TemplateDTO, TemplateForm } from "./types";

export function TemplateDialog({
  template,
  today,
  accounts,
  categories,
  payees,
  onClose,
}: {
  /** Null creates a new template. */
  template: TemplateDTO | null;
  today: string;
  accounts: AccountOpt[];
  categories: Opt[];
  payees: Opt[];
  onClose: () => void;
}) {
  const editing = template !== null;
  const [form, setForm] = useState<TemplateForm>(() => initialForm(template, accounts, today));
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof TemplateForm>(key: K, value: TemplateForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const account = accounts.find((a) => a.id === form.accountId);
  const sameCurrency = accounts.filter((a) => a.currency === form.currency && a.id !== form.accountId);
  const dayBased = form.freq === "monthly" || form.freq === "yearly";
  const preview = scheduleText(ruleFrom(form));

  async function submit() {
    setBusy(true);
    const r = await saveTemplateAction(form);
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    toast.success(editing ? "Template saved." : "Template added. Future occurrences generated.");
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit template" : "New template"}</DialogTitle>
          <DialogDescription>{preview}.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <Field id="t-name" label="Name">
            <Input id="t-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={120} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="t-type" label="Type">
              <Pick
                id="t-type"
                value={form.type}
                disabled={editing}
                onChange={(v) => v && set("type", v as TemplateForm["type"])}
                options={TYPE_OPTIONS}
              />
            </Field>
            <Field id="t-account" label="Account" hint={editing ? "Fixed after creation." : undefined}>
              <Pick
                id="t-account"
                value={form.accountId || null}
                disabled={editing}
                placeholder="Pick an account"
                onChange={(v) => {
                  const next = accounts.find((a) => a.id === v);
                  setForm((f) => ({ ...f, accountId: v ?? "", currency: next?.currency ?? f.currency, toAccountId: null }));
                }}
                options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
              />
            </Field>
          </div>

          {form.type === "transfer" ? (
            <Field id="t-to" label="To account" hint="Same currency only.">
              <Pick
                id="t-to"
                value={form.toAccountId}
                disabled={editing}
                placeholder="Pick an account"
                onChange={(v) => set("toAccountId", v)}
                options={sameCurrency.map((a) => ({ value: a.id, label: a.name }))}
              />
            </Field>
          ) : null}

          <div className="grid gap-4 rounded-lg border p-3 sm:grid-cols-2">
            <Field id="t-freq" label="Repeats">
              <Pick id="t-freq" value={form.freq} onChange={(v) => v && set("freq", v as TemplateForm["freq"])} options={FREQ_OPTIONS} />
            </Field>
            <Field id="t-interval" label="Every">
              <Input
                id="t-interval"
                type="number"
                min={1}
                max={1000}
                value={form.interval}
                onChange={(e) => set("interval", Number(e.target.value))}
              />
            </Field>
            {form.freq === "weekly" ? (
              <Field id="t-weekday" label="On">
                <Pick
                  id="t-weekday"
                  value={form.weekday === null ? null : String(form.weekday)}
                  onChange={(v) => set("weekday", v === null ? null : Number(v))}
                  options={WEEKDAY_OPTIONS}
                />
              </Field>
            ) : null}
            {dayBased ? (
              <Field id="t-monthday" label="Day of month" hint="-1 means the last day of the month.">
                <Input
                  id="t-monthday"
                  type="number"
                  min={-1}
                  max={31}
                  value={form.monthDay ?? ""}
                  onChange={(e) => set("monthDay", e.target.value === "" ? null : Number(e.target.value))}
                />
              </Field>
            ) : null}
            <Field id="t-start" label="Starts">
              <Input id="t-start" type="date" value={form.start} onChange={(e) => set("start", e.target.value)} />
            </Field>
            <Field id="t-end" label="Ends">
              <Pick
                id="t-end"
                value={form.endMode}
                onChange={(v) => v && set("endMode", v as TemplateForm["endMode"])}
                options={[
                  { value: "never", label: "Never" },
                  { value: "date", label: "On a date" },
                  { value: "count", label: "After a number of times" },
                ]}
              />
            </Field>
            {form.endMode === "date" ? (
              <Field id="t-until" label="End date">
                <Input id="t-until" type="date" value={form.until} onChange={(e) => set("until", e.target.value)} />
              </Field>
            ) : null}
            {form.endMode === "count" ? (
              <Field id="t-count" label="Occurrences">
                <Input
                  id="t-count"
                  type="number"
                  min={1}
                  value={form.count}
                  onChange={(e) => set("count", Number(e.target.value))}
                />
              </Field>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="t-amount"
              label={`Amount${account ? ` (${form.currency})` : ""}`}
              hint="Enter the size of the payment. Sign comes from the type."
            >
              <Input
                id="t-amount"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => set("amount", e.target.value)}
                placeholder={absDecimal("0", isoDecimals(form.currency))}
              />
            </Field>
            <Field id="t-model" label="Amount model">
              <Pick
                id="t-model"
                value={form.amountModel}
                onChange={(v) => v && set("amountModel", v as TemplateForm["amountModel"])}
                options={[
                  { value: "fixed", label: "Fixed" },
                  { value: "estimate", label: "Estimate (varies)" },
                ]}
              />
            </Field>
            <Field id="t-category" label="Category">
              <Pick
                id="t-category"
                value={form.categoryId}
                allowNone
                placeholder="No category"
                onChange={(v) => set("categoryId", v)}
                options={categories.map((c) => ({ value: c.id, label: c.label }))}
              />
            </Field>
            <Field id="t-payee" label="Payee">
              <Pick
                id="t-payee"
                value={form.payeeId}
                allowNone
                placeholder="No payee"
                onChange={(v) => set("payeeId", v)}
                options={payees.map((p) => ({ value: p.id, label: p.label }))}
              />
            </Field>
          </div>

          <Field id="t-notes" label="Notes">
            <Textarea id="t-notes" rows={2} maxLength={2000} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>

          <label className="flex items-center justify-between gap-4 rounded-lg border p-3">
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">Post automatically</span>
              <span className="text-xs text-muted-foreground">
                {form.autoPost ? "Transactions post on their date." : "Each occurrence waits for your confirmation."}
              </span>
            </span>
            <Switch checked={form.autoPost} onCheckedChange={(v) => set("autoPost", v)} />
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || form.name.trim() === ""}>
            {editing ? "Save" : "Add template"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function initialForm(template: TemplateDTO | null, accounts: AccountOpt[], today: string): TemplateForm {
  if (template) {
    const r = template.rule;
    const decimals = isoDecimals(template.currency);
    const absMinor = template.amount.startsWith("-") ? template.amount.slice(1) : template.amount;
    return {
      id: template.id,
      name: template.name,
      type: template.type,
      freq: r.freq,
      interval: r.interval,
      weekday: r.byWeekday?.[0] ?? null,
      monthDay: r.byMonthDay ?? null,
      start: r.start,
      endMode: r.until ? "date" : r.count ? "count" : "never",
      until: r.until ?? "",
      count: r.count ?? 12,
      amount: absDecimal(absMinor, decimals),
      amountModel: template.amountModel === "variable" ? "estimate" : "fixed",
      currency: template.currency,
      accountId: template.accountId,
      toAccountId: template.transferToAccountId,
      categoryId: template.categoryId,
      payeeId: template.payeeId,
      notes: template.notes ?? "",
      autoPost: template.postingMode === "auto_post",
    };
  }
  const first = accounts[0];
  return {
    name: "",
    type: "expense",
    freq: "monthly",
    interval: 1,
    weekday: new Date(`${today}T00:00:00Z`).getUTCDay(),
    monthDay: Number(today.slice(8, 10)),
    start: today,
    endMode: "never",
    until: "",
    count: 12,
    amount: "",
    amountModel: "fixed",
    currency: first?.currency ?? "USD",
    accountId: first?.id ?? "",
    toAccountId: null,
    categoryId: null,
    payeeId: null,
    notes: "",
    autoPost: false,
  };
}
