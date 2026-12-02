"use client";

import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Money } from "@/components/money";
import { cn } from "@/lib/utils";
import type { Lookups, StatusValue, TxRow } from "./types";

export function StatusBadge({ status }: { status: StatusValue }) {
  return (
    <Badge variant={status === "cleared" ? "secondary" : status === "draft" ? "destructive" : "outline"} className="capitalize">
      {status}
    </Badge>
  );
}

export function decimalsFor(lookups: Lookups, accountId: string, currency: string): number {
  return lookups.accounts.find((a) => a.id === accountId)?.decimals ?? isoDecimals(currency);
}

export function TxAmount({ row, lookups, className }: { row: Pick<TxRow, "amount" | "currency" | "accountId" | "type">; lookups: Lookups; className?: string }) {
  const outflow = BigInt(row.amount) < 0n;
  return (
    <Money
      minor={row.amount}
      currency={row.currency}
      decimals={decimalsFor(lookups, row.accountId, row.currency)}
      className={cn(outflow && row.type !== "transfer" && "text-destructive", className)}
    />
  );
}

export function categoryLabel(row: TxRow, lookups: Lookups): string {
  if (row.type === "transfer") return "Transfer";
  if (row.splits.length > 1) return `Split (${row.splits.length})`;
  const id = row.splits[0]?.categoryId;
  return id ? (lookups.categories.find((c) => c.id === id)?.label ?? "Unknown") : "Uncategorized";
}

export function payeeLabel(row: TxRow): string {
  return row.payeeName ?? row.rawPayee ?? (row.type === "transfer" ? "Transfer" : "No payee");
}

/** Payee picker: search existing, or create by typing a new name. */
export type PayeeValue = { payeeId: string | null; payeeName: string };

export function PayeeCombobox({
  payees,
  value,
  onChange,
  disabled,
}: {
  payees: Lookups["payees"];
  value: PayeeValue;
  onChange: (v: PayeeValue) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const trimmed = q.trim();
  const exact = payees.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  const label = value.payeeName || "No payee";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className="w-full justify-between font-normal" aria-label="Payee">
          <span className={cn("truncate", !value.payeeName && "text-muted-foreground")}>{label}</span>
          <ChevronsUpDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search or create payee" value={q} onValueChange={setQ} />
          <CommandList>
            <CommandEmpty>No payees match.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none__"
                onSelect={() => {
                  onChange({ payeeId: null, payeeName: "" });
                  setOpen(false);
                }}
              >
                No payee
              </CommandItem>
              {payees.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.name}
                  onSelect={() => {
                    onChange({ payeeId: p.id, payeeName: p.name });
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <CheckIcon className={cn(value.payeeId === p.id ? "opacity-100" : "opacity-0")} />
                  {p.name}
                </CommandItem>
              ))}
              {trimmed && !exact ? (
                <CommandItem
                  value={`__create__${trimmed}`}
                  onSelect={() => {
                    onChange({ payeeId: null, payeeName: trimmed });
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <PlusIcon />
                  Create &ldquo;{trimmed}&rdquo;
                </CommandItem>
              ) : null}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Multi-select popover with search. Used by the filters bar. */
export function MultiPick({
  label,
  items,
  selected,
  onChange,
}: {
  label: string;
  items: { id: string; label: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const set = new Set(selected);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn(selected.length > 0 && "border-primary/60")}>
          {label}
          {selected.length > 0 ? <Badge variant="secondary">{selected.length}</Badge> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder={`Filter ${label.toLowerCase()}`} />
          <CommandList>
            <CommandEmpty>Nothing found.</CommandEmpty>
            <CommandGroup>
              {items.map((it) => (
                <CommandItem
                  key={it.id}
                  value={it.label}
                  onSelect={() => {
                    const next = new Set(set);
                    if (next.has(it.id)) next.delete(it.id);
                    else next.add(it.id);
                    onChange([...next]);
                  }}
                >
                  <CheckIcon className={cn(set.has(it.id) ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{it.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
