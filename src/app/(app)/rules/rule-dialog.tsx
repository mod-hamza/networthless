"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CONDITION_FIELDS, type ConditionField, type ConditionOp } from "@/lib/rules/match";
import { createRuleAction, previewRuleAction, updateRuleAction, type PreviewResult } from "./actions";
import {
  ACTION_LABELS,
  FIELD_LABELS,
  FIELD_OPS,
  OP_LABELS,
  WEEKDAYS,
  buildActions,
  buildConditions,
  emptyAction,
  emptyCondition,
  emptyForm,
  prefilledForm,
  type RulePrefill,
  valueKind,
  ruleToForm,
  type ActRow,
  type ActionType,
  type CondRow,
  type Option,
  type RuleForm,
} from "./rule-model";

export type RuleDialogInitial = {
  id: string;
  name: string;
  enabled: boolean;
  conditions: unknown;
  actions: unknown;
};

export type RuleDialogOptions = {
  categories: Option[];
  tags: Option[];
  projects: Option[];
  accounts: Option[];
  loanAccounts: Option[];
  /** Decimals of the household base currency. Amount conditions use it. */
  decimals: number;
};

const ACTION_TYPES_LIST = Object.keys(ACTION_LABELS) as ActionType[];
const NONE = "__none__";

export function RuleDialog({
  open,
  onOpenChange,
  initial,
  options,
  prefill,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: RuleDialogInitial | null;
  options: RuleDialogOptions;
  prefill?: RulePrefill;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {open ? <RuleEditor initial={initial} options={options} prefill={prefill} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RuleEditor({
  initial,
  options,
  prefill,
  onDone,
}: {
  initial: RuleDialogInitial | null;
  options: RuleDialogOptions;
  prefill?: RulePrefill;
  onDone: () => void;
}) {
  const [form, setForm] = useState<RuleForm>(() =>
    initial ? ruleToForm(initial, options.decimals) : prefill ? prefilledForm(prefill) : emptyForm(),
  );
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const patchCond = (key: string, patch: Partial<CondRow>) =>
    setForm((f) => ({ ...f, conditions: f.conditions.map((c) => (c.key === key ? { ...c, ...patch } : c)) }));
  const patchAct = (key: string, patch: Partial<ActRow>) =>
    setForm((f) => ({ ...f, actions: f.actions.map((a) => (a.key === key ? { ...a, ...patch } : a)) }));

  const build = () => {
    try {
      return { conditions: buildConditions(form, options.decimals), actions: buildActions(form) };
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Check the rule");
      return null;
    }
  };

  const runPreview = async () => {
    const built = build();
    if (!built) return;
    setPreviewing(true);
    try {
      setPreview(await previewRuleAction(built.conditions));
    } catch {
      toast.error("Preview failed. Try again.");
    } finally {
      setPreviewing(false);
    }
  };

  const save = async () => {
    if (!form.name.trim()) return toast.error("Give the rule a name");
    const built = build();
    if (!built) return;
    setSaving(true);
    try {
      const input = { name: form.name.trim(), enabled: form.enabled, ...built };
      const res = initial ? await updateRuleAction(initial.id, input) : await createRuleAction(input);
      if (!res.ok) return toast.error(res.error);
      toast.success(initial ? "Rule saved" : "Rule added");
      onDone();
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initial ? "Edit rule" : "New rule"}</DialogTitle>
      </DialogHeader>

      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="rule-name">Name</Label>
            <Input id="rule-name" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="flex items-center gap-2 pb-2">
            <Switch id="rule-enabled" checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} />
            <Label htmlFor="rule-enabled">Enabled</Label>
          </div>
        </div>

        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">When</span>
            <Select value={form.match} onValueChange={(v) => setForm({ ...form, match: v as "all" | "any" })}>
              <SelectTrigger className="w-28" aria-label="Match all or any">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">all match</SelectItem>
                <SelectItem value="any">any match</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {form.conditions.map((c) => (
            <ConditionRow
              key={c.key}
              row={c}
              options={options}
              canRemove={form.conditions.length > 1}
              onChange={(patch) => patchCond(c.key, patch)}
              onRemove={() => setForm((f) => ({ ...f, conditions: f.conditions.filter((x) => x.key !== c.key) }))}
            />
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={form.conditions.length >= 20}
            onClick={() => setForm((f) => ({ ...f, conditions: [...f.conditions, emptyCondition()] }))}
          >
            Add condition
          </Button>
        </section>

        <section className="space-y-3">
          <p className="text-sm text-muted-foreground">Then</p>
          {form.actions.map((a) => (
            <ActionRow
              key={a.key}
              row={a}
              options={options}
              canRemove={form.actions.length > 1}
              onChange={(patch) => patchAct(a.key, patch)}
              onRemove={() => setForm((f) => ({ ...f, actions: f.actions.filter((x) => x.key !== a.key) }))}
            />
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={form.actions.length >= 20}
            onClick={() => setForm((f) => ({ ...f, actions: [...f.actions, emptyAction()] }))}
          >
            Add action
          </Button>
        </section>

        <section className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Preview against the last 12 months</p>
            <Button type="button" variant="secondary" size="sm" onClick={runPreview} disabled={previewing}>
              {previewing ? "Checking" : "Preview"}
            </Button>
          </div>
          <PreviewBlock result={preview} />
        </section>
      </div>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" onClick={save} disabled={saving}>
          {saving ? "Saving" : "Save rule"}
        </Button>
      </DialogFooter>
    </>
  );
}

function ConditionRow({
  row,
  options,
  canRemove,
  onChange,
  onRemove,
}: {
  row: CondRow;
  options: RuleDialogOptions;
  canRemove: boolean;
  onChange: (patch: Partial<CondRow>) => void;
  onRemove: () => void;
}) {
  const ops = FIELD_OPS[row.field];
  const kind = valueKind(row.field, row.op);
  const pickField = (field: ConditionField) => {
    const op = FIELD_OPS[field].includes(row.op) ? row.op : FIELD_OPS[field][0];
    onChange({ field, op, value: "", value2: "" });
  };

  return (
    <div className="grid gap-2 sm:grid-cols-[9rem_10rem_1fr_auto] sm:items-center">
      <Select value={row.field} onValueChange={(v) => pickField(v as ConditionField)}>
        <SelectTrigger aria-label="Condition field">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CONDITION_FIELDS.map((f) => (
            <SelectItem key={f} value={f}>
              {FIELD_LABELS[f]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={row.op} onValueChange={(v) => onChange({ op: v as ConditionOp, value: "", value2: "" })}>
        <SelectTrigger aria-label="Condition operator">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((o) => (
            <SelectItem key={o} value={o}>
              {OP_LABELS[o]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="flex gap-2">
        {kind === "account" ? (
          <OptionSelect
            label="Account"
            value={row.value}
            options={options.accounts}
            onChange={(v) => onChange({ value: v })}
          />
        ) : kind === "weekday" ? (
          <Select value={row.value || NONE} onValueChange={(v) => onChange({ value: v === NONE ? "" : v })}>
            <SelectTrigger aria-label="Weekday">
              <SelectValue placeholder="Pick a day" />
            </SelectTrigger>
            <SelectContent>
              {WEEKDAYS.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : kind === "pair" ? (
          <>
            <Input
              aria-label="Range start"
              inputMode={row.field === "amount" ? "decimal" : "numeric"}
              placeholder={row.field === "amount" ? "Min" : "From"}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
            <Input
              aria-label="Range end"
              inputMode={row.field === "amount" ? "decimal" : "numeric"}
              placeholder={row.field === "amount" ? "Max" : "To"}
              value={row.value2}
              onChange={(e) => onChange({ value2: e.target.value })}
            />
          </>
        ) : (
          <Input
            aria-label="Condition value"
            inputMode={kind === "amount" || kind === "int" ? "decimal" : "text"}
            placeholder={row.op === "in" ? "Comma separated" : row.field === "amount" ? "e.g. 12.50" : ""}
            value={row.value}
            onChange={(e) => onChange({ value: e.target.value })}
          />
        )}
      </div>

      <Button type="button" variant="ghost" size="sm" onClick={onRemove} disabled={!canRemove} aria-label="Remove condition">
        Remove
      </Button>
    </div>
  );
}

function ActionRow({
  row,
  options,
  canRemove,
  onChange,
  onRemove,
}: {
  row: ActRow;
  options: RuleDialogOptions;
  canRemove: boolean;
  onChange: (patch: Partial<ActRow>) => void;
  onRemove: () => void;
}) {
  const toggleTag = (id: string, on: boolean) =>
    onChange({ tags: on ? [...row.tags, id] : row.tags.filter((t) => t !== id) });

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Select value={row.type} onValueChange={(v) => onChange({ type: v as ActionType })}>
          <SelectTrigger aria-label="Action type" className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTION_TYPES_LIST.map((t) => (
              <SelectItem key={t} value={t}>
                {ACTION_LABELS[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" variant="ghost" size="sm" onClick={onRemove} disabled={!canRemove} aria-label="Remove action">
          Remove
        </Button>
      </div>

      {row.type === "set_category" ? (
        <OptionSelect label="Category" value={row.category} options={options.categories} onChange={(v) => onChange({ category: v })} />
      ) : null}
      {row.type === "set_project" ? (
        <OptionSelect label="Project" value={row.project} options={options.projects} onChange={(v) => onChange({ project: v })} />
      ) : null}
      {row.type === "link_loan_payment" ? (
        <OptionSelect label="Loan or mortgage account" value={row.account} options={options.loanAccounts} onChange={(v) => onChange({ account: v })} />
      ) : null}
      {row.type === "set_payee" ? (
        <Input aria-label="Payee name" maxLength={120} placeholder="Payee name" value={row.payee} onChange={(e) => onChange({ payee: e.target.value })} />
      ) : null}
      {row.type === "add_tags" ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {options.tags.length === 0 ? <p className="text-sm text-muted-foreground">No tags yet. Add some on Organize.</p> : null}
          {options.tags.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={row.tags.includes(t.id)} onCheckedChange={(v) => toggleTag(t.id, v === true)} />
              <span className="truncate">{t.label}</span>
            </label>
          ))}
        </div>
      ) : null}
      {row.type === "mark_reviewed" ? <p className="text-sm text-muted-foreground">Matching transactions are marked reviewed.</p> : null}
    </div>
  );
}

function OptionSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
}) {
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger aria-label={label} className="w-full">
        <SelectValue placeholder={`Pick ${label.toLowerCase()}`} />
      </SelectTrigger>
      <SelectContent>
        {options.length === 0 ? <SelectItem value={NONE}>Nothing to pick</SelectItem> : null}
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PreviewBlock({ result }: { result: PreviewResult | null }) {
  if (!result) return <p className="text-sm text-muted-foreground">Run a preview to see matches before saving.</p>;
  if (!result.ok) return <p className="text-sm text-destructive">{result.error}</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-medium tabular-nums">{result.count}</span> matching transactions out of {result.scanned} checked
        since {result.since}.
      </p>
      {result.transactions.length > 0 ? (
        <ul className="divide-y text-sm">
          {result.transactions.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate">{t.payee ?? t.rawPayee ?? "Unknown payee"}</p>
                <p className="text-xs text-muted-foreground tabular-nums">{t.date}</p>
              </div>
              <Money minor={t.amount} currency={t.currency} decimals={t.decimals} className="shrink-0" />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
