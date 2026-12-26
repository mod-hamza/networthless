"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { ReceiptIcon } from "lucide-react";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CURRENCIES } from "@/db/currencies";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { splitExpense, type SplitMode, type SplitParticipant } from "@/lib/engine/split";
import { toMinor } from "@/lib/money";
import { addSharedExpenseAction } from "./actions";
import type { AccountOption, CategoryOption, ContactDTO } from "./dto";

const ME = "me";
const MODE_LABEL: Record<SplitMode, string> = { equal: "Equally", exact: "Exact amounts", percent: "Percentages", shares: "Shares" };
const VALUE_HINT: Record<SplitMode, string> = { equal: "", exact: "Amount", percent: "%", shares: "Shares" };

function decimalsOf(code: string) {
  return isoDecimals(code);
}

export function SharedExpenseDialog({
  contacts,
  accounts,
  categories,
  today,
  baseCurrency,
}: {
  contacts: ContactDTO[];
  accounts: AccountOption[];
  categories: CategoryOption[];
  today: string;
  baseCurrency: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [payer, setPayer] = useState(ME);
  const [total, setTotal] = useState("");
  const [currency, setCurrency] = useState(accounts[0]?.currency ?? baseCurrency);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("none");
  const [mode, setMode] = useState<SplitMode>("equal");
  const [picked, setPicked] = useState<Record<string, boolean>>({ [ME]: true });
  const [values, setValues] = useState<Record<string, string>>({});

  const decimals = decimalsOf(currency);
  const people = useMemo(() => [{ id: ME, name: "You" }, ...contacts.map((c) => ({ id: c.id, name: c.name }))], [contacts]);
  const chosen = useMemo(() => people.filter((p) => picked[p.id]), [people, picked]);

  const preview = useMemo(() => {
    const t = total.trim().replace(",", ".");
    if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t) || chosen.length === 0) return { shares: null, problem: null as string | null };
    try {
      const totalMinor = toMinor(t, decimals);
      if (totalMinor <= 0n) return { shares: null, problem: null };
      const parts: SplitParticipant[] = chosen.map((p) => {
        const v = (values[p.id] ?? "").replace(",", ".");
        if (mode === "exact") return { id: p.id, amount: /^\d+(\.\d*)?$|^\.\d+$/.test(v) ? toMinor(v, decimals) : 0n };
        if (mode === "percent") return { id: p.id, percentBps: Math.round(Number(v || 0) * 100) };
        if (mode === "shares") return { id: p.id, shares: Number(v || 0) };
        return { id: p.id };
      });
      return { shares: splitExpense(totalMinor, mode, parts), problem: null };
    } catch (e) {
      return { shares: null, problem: e instanceof Error ? e.message : "Cannot split that." };
    }
  }, [total, chosen, values, mode, decimals]);

  function pickAccount(id: string) {
    setAccountId(id);
    const a = accounts.find((x) => x.id === id);
    if (a) setCurrency(a.currency);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await addSharedExpenseAction({
        payer,
        total,
        currency,
        date,
        description,
        categoryId: categoryId === "none" ? null : categoryId,
        accountId: payer === ME ? accountId : null,
        splitMode: mode,
        participants: chosen.map((p) => ({ contactId: p.id, value: values[p.id] ?? "" })),
      });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      setOpen(false);
      setTotal("");
      setDescription("");
      setValues({});
      router.refresh();
    });
  }

  const myAccounts = accounts;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button disabled={contacts.length === 0} title={contacts.length === 0 ? "Add a contact first" : undefined}>
          <ReceiptIcon /> Add shared expense
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Shared expense</DialogTitle>
            <DialogDescription>Only your share counts as spending. The rest is tracked as an IOU.</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="se-desc">What was it</Label>
            <Input id="se-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} required />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="se-total">Total</Label>
              <Input id="se-total" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="se-date">Date</Label>
              <Input id="se-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Paid by</Label>
            <Select value={payer} onValueChange={setPayer}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {people.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {payer === ME ? (
            <div className="space-y-1.5">
              <Label>Paid from</Label>
              <Select value={accountId} onValueChange={pickAccount}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Account" />
                </SelectTrigger>
                <SelectContent>
                  {myAccounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>Currency</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.code} {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Your category</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Uncategorized</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.depth ? "- " : ""}
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Split</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as SplitMode)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(MODE_LABEL) as SplitMode[]).map((m) => (
                  <SelectItem key={m} value={m}>
                    {MODE_LABEL[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>Who is in</Label>
            {people.map((p) => {
              const share = preview.shares?.find((s) => s.id === p.id);
              return (
                <div key={p.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`se-p-${p.id}`}
                    checked={!!picked[p.id]}
                    onCheckedChange={(v) => setPicked((s) => ({ ...s, [p.id]: v === true }))}
                    aria-label={p.name}
                  />
                  <Label htmlFor={`se-p-${p.id}`} className="min-w-0 flex-1 truncate font-normal">
                    {p.name}
                  </Label>
                  {mode !== "equal" && picked[p.id] ? (
                    <Input
                      className="h-8 w-24"
                      inputMode="decimal"
                      placeholder={VALUE_HINT[mode]}
                      aria-label={`${p.name} ${VALUE_HINT[mode]}`}
                      value={values[p.id] ?? ""}
                      onChange={(e) => setValues((s) => ({ ...s, [p.id]: e.target.value }))}
                    />
                  ) : null}
                  <span className="w-24 text-right text-sm text-muted-foreground">
                    {share ? <Money minor={share.amount.toString()} currency={currency} decimals={decimals} /> : "-"}
                  </span>
                </div>
              );
            })}
            {preview.problem ? (
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {preview.problem}
              </p>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={pending || !description.trim() || !preview.shares || (payer === ME && !accountId)}>
              {pending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
