"use client";

import { FileTextIcon } from "lucide-react";
import { useState } from "react";
import { Anim } from "@/components/anim/lottie";
import { DuplicateBanner } from "@/components/transactions/duplicate-banner";
import type { Lookups } from "@/components/transactions/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fromMinor } from "@/lib/money";
import type { ReviewItem } from "@/server/services/receipts";
import { ConfidenceField } from "./confidence";

export type ConfirmEdits = {
  date?: string;
  amount?: string;
  accountId?: string;
  categoryId?: string | null;
  payeeName?: string;
};

const NONE = "__none__";

const SOURCE_LABEL: Record<string, string> = {
  rule: "rule",
  learned: "learned from your edits",
  llm: "AI guess",
  payee_default: "payee default",
  manual: "you",
};

function magnitude(minor: string, decimals: number): string {
  const n = BigInt(minor);
  return fromMinor(n < 0n ? -n : n, decimals);
}

function Preview({ item }: { item: ReviewItem }) {
  const [failed, setFailed] = useState(false);
  const a = item.attachment;
  if (!a) {
    return (
      <div className="flex h-full min-h-48 items-center justify-center rounded-lg bg-muted/40 p-6 text-center text-sm text-muted-foreground">
        No receipt image on this draft.
      </div>
    );
  }
  if (a.mimeType.startsWith("image/") && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={a.url}
        alt={`Receipt ${a.filename}`}
        onError={() => setFailed(true)}
        className="max-h-[70vh] w-full rounded-lg bg-muted/40 object-contain"
      />
    );
  }
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-lg bg-muted/40 p-6 text-center text-sm text-muted-foreground">
      <FileTextIcon className="size-8" aria-hidden />
      <p className="max-w-full truncate">{a.filename}</p>
      <a className="text-primary underline-offset-4 hover:underline" href={`${a.url}&download=1`}>
        Download to view
      </a>
    </div>
  );
}

/** Side by side (stacked below lg): receipt on one side, editable fields on the other. */
export function ReviewCard({
  item,
  lookups,
  busy,
  popped,
  onConfirm,
  onDiscard,
}: {
  item: ReviewItem;
  lookups: Lookups;
  busy: boolean;
  popped: boolean;
  onConfirm: (edits: ConfirmEdits, status: "pending" | "cleared") => void;
  onDiscard: () => void;
}) {
  const decimals = lookups.accounts.find((a) => a.id === item.accountId)?.decimals ?? lookups.base.decimals;
  const initial = {
    date: item.date,
    amount: BigInt(item.amount) === 0n ? "" : magnitude(item.amount, decimals),
    accountId: item.accountId,
    categoryId: item.categoryId,
  };
  const [merchant, setMerchant] = useState(item.payeeName ?? item.rawPayee ?? "");
  const [date, setDate] = useState(initial.date);
  const [amount, setAmount] = useState(initial.amount);
  const [accountId, setAccountId] = useState(initial.accountId);
  const [categoryId, setCategoryId] = useState<string | null>(initial.categoryId);
  const [status, setStatus] = useState<"pending" | "cleared">("cleared");

  const acct = lookups.accounts.find((a) => a.id === accountId);
  const c = item.confidence;
  const conf = (k: keyof NonNullable<typeof c>) => (c ? c[k] : null);

  const submit = () => {
    const edits: ConfirmEdits = {};
    if (date !== initial.date) edits.date = date;
    if (amount !== initial.amount) edits.amount = amount;
    if (accountId !== initial.accountId) edits.accountId = accountId;
    if (categoryId !== initial.categoryId) edits.categoryId = categoryId;
    if (merchant.trim() && merchant.trim() !== (item.payeeName ?? "")) edits.payeeName = merchant.trim();
    onConfirm(edits, status);
  };

  const id = (n: string) => `${n}-${item.id}`;
  return (
    <Card className="relative grid gap-4 p-4 lg:grid-cols-2" data-testid="review-card">
      <Preview item={item} />
      <div className="space-y-3">
        {item.ocr?.error ? (
          <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
            {item.ocr.error}
          </p>
        ) : null}
        <DuplicateBanner transactionId={item.id} decimals={decimals} />
        <ConfidenceField label="Merchant" htmlFor={id("merchant")} confidence={conf("merchant")}>
          <Input id={id("merchant")} list={id("payees")} value={merchant} onChange={(e) => setMerchant(e.target.value)} />
          <datalist id={id("payees")}>
            {lookups.payees.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        </ConfidenceField>
        <div className="grid grid-cols-2 gap-3">
          <ConfidenceField label="Date" htmlFor={id("date")} confidence={conf("date")}>
            <Input id={id("date")} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </ConfidenceField>
          <ConfidenceField label="Amount" htmlFor={id("amount")} confidence={conf("amount")}>
            <Input
              id={id("amount")}
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
            />
          </ConfidenceField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <ConfidenceField label="Currency" htmlFor={id("currency")} confidence={conf("currency")}>
            <Input id={id("currency")} readOnly value={acct?.currency ?? item.currency} className="bg-muted/40" />
          </ConfidenceField>
          <ConfidenceField label="Account" confidence={conf("account")}>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger aria-label="Account">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {lookups.accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ConfidenceField>
        </div>
        {item.ocr?.detectedCurrency && item.ocr.detectedCurrency !== (acct?.currency ?? item.currency) ? (
          <p className="text-xs text-muted-foreground">
            Receipt says {item.ocr.detectedCurrency}. Pick an account in that currency, or the amount is booked as{" "}
            {acct?.currency ?? item.currency}.
          </p>
        ) : null}
        <ConfidenceField label="Category" confidence={conf("category")}>
          <Select value={categoryId ?? NONE} onValueChange={(v) => setCategoryId(v === NONE ? null : v)}>
            <SelectTrigger aria-label="Category">
              <SelectValue placeholder="Uncategorized" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Uncategorized</SelectItem>
              {lookups.categories.map((cat) => (
                <SelectItem key={cat.id} value={cat.id}>
                  {cat.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ConfidenceField>
        {item.categorizationSource ? (
          <p className="text-xs text-muted-foreground">
            Category by {SOURCE_LABEL[item.categorizationSource] ?? item.categorizationSource}
            {item.categorizationConfidence !== null ? ` (${Math.round(item.categorizationConfidence * 100)}%)` : ""}.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Select value={status} onValueChange={(v) => setStatus(v as "pending" | "cleared")}>
            <SelectTrigger aria-label="Status after confirming" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="cleared">Cleared</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
            </SelectContent>
          </Select>
          <Button disabled={busy} onClick={submit}>
            Confirm
          </Button>
          <Button variant="outline" disabled={busy} onClick={onDiscard}>
            Discard
          </Button>
          {item.attachment ? <Badge variant="outline">{item.ocr?.provider ?? "receipt"}</Badge> : null}
        </div>
      </div>
      {popped ? (
        <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-background/80">
          <Anim name="check-pop" size={96} />
        </div>
      ) : null}
    </Card>
  );
}
