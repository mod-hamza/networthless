"use client";

import type { RefObject } from "react";
import type { QuickAddAccount, QuickAddCategory } from "@/app/quick-add-actions";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NO_CATEGORY, type QuickAddForm } from "./model";

type Props = {
  form: QuickAddForm;
  accounts: QuickAddAccount[];
  /** Already filtered to the current entry type. */
  categories: QuickAddCategory[];
  amountRef: RefObject<HTMLInputElement | null>;
  onChange: (patch: Partial<QuickAddForm>) => void;
};

const TYPE_OPTIONS = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
] as const;

export function QuickAddFields({ form, accounts, categories, amountRef, onChange }: Props) {
  return (
    <div className="grid gap-3">
      <div role="group" aria-label="Entry type" className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
        {TYPE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-pressed={form.type === opt.value}
            onClick={() => onChange({ type: opt.value })}
            className="rounded-sm px-3 py-1.5 text-sm text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Input
          ref={amountRef}
          autoFocus
          inputMode="decimal"
          aria-label="Amount"
          placeholder="0.00"
          value={form.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
          className="text-lg tabular-nums"
        />
        <Select value={form.accountId} onValueChange={(v) => onChange({ accountId: v })}>
          <SelectTrigger aria-label="Account" className="min-w-36">
            <SelectValue placeholder="Account" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name} <span className="text-muted-foreground">{a.currency}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Select value={form.categoryId} onValueChange={(v) => onChange({ categoryId: v })}>
        <SelectTrigger aria-label="Category" className="w-full">
          <SelectValue placeholder="No category" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_CATEGORY}>No category</SelectItem>
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="grid grid-cols-2 gap-2">
        <Input
          aria-label="Payee"
          placeholder="Payee"
          value={form.payee}
          onChange={(e) => onChange({ payee: e.target.value })}
        />
        <Input
          type="date"
          aria-label="Date"
          value={form.date}
          onChange={(e) => onChange({ date: e.target.value })}
        />
      </div>
    </div>
  );
}
