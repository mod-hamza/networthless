"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { confirmBatch, confirmDraft, discardDraftAction } from "@/app/(app)/review/actions";
import { celebrate } from "@/components/celebrate";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { isBatchReady } from "@/components/receipts/confidence";
import { ReviewCard, type ConfirmEdits } from "@/components/receipts/review-card";
import { UploadZone } from "@/components/receipts/upload-zone";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import type { ReviewItem } from "@/server/services/receipts";
import type { Lookups } from "./types";

const POP_MS = 700;

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return (
    !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.getAttribute?.("role") === "combobox")
  );
}

export function ReviewList({ items, processing, lookups }: { items: ReviewItem[]; processing: number; lookups: Lookups }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [index, setIndex] = useState(0);
  const [popped, setPopped] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const ready = items.filter((i) => isBatchReady(i.confidence));
  const at = Math.min(index, Math.max(items.length - 1, 0));
  const current = items[at];

  // While receipts are still being read, poll for the finished drafts.
  useEffect(() => {
    if (processing <= 0) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [processing, router]);

  const move = useCallback((d: number) => setIndex((i) => Math.max(0, Math.min(items.length - 1, i + d))), [items.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "j") move(1);
      else if (e.key === "k") move(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move]);

  const confirm = (item: ReviewItem, edits: ConfirmEdits, status: "pending" | "cleared") =>
    start(async () => {
      const r = await confirmDraft({ id: item.id, status, edits });
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setPopped(item.id);
      toast.success("Confirmed");
      if (items.length === 1) celebrate("coin");
      await new Promise((res) => setTimeout(res, POP_MS));
      setPopped(null);
      router.refresh();
    });

  const discard = (item: ReviewItem) =>
    start(async () => {
      const r = await discardDraftAction(item.id);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success("Discarded");
      router.refresh();
    });

  const batch = () =>
    start(async () => {
      const r = await confirmBatch([...picked]);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success(`${r.confirmed.length} confirmed`);
      if (r.skipped.length) toast.error(`${r.skipped.length} skipped: ${r.skipped[0]?.reason}`);
      setPicked(new Set());
      if (r.confirmed.length === items.length) celebrate("coin");
      router.refresh();
    });

  const toggle = (id: string, on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const selected = ready.filter((r) => picked.has(r.id)).length;
  return (
    <div className="space-y-4">
      <UploadZone processing={processing} />

      {ready.length > 0 ? (
        <Card className="space-y-3 p-4" aria-label="Batch confirm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium">Ready to confirm</h2>
              <p className="text-xs text-muted-foreground">Every field scored 90% or higher. Still your call.</p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setPicked(selected === ready.length ? new Set() : new Set(ready.map((r) => r.id)))}
              >
                {selected === ready.length ? "Clear" : "Select all"}
              </Button>
              <Button size="sm" disabled={pending || selected === 0} onClick={batch}>
                Confirm {selected > 0 ? selected : ""} selected
              </Button>
            </div>
          </div>
          <ul className="divide-y">
            {ready.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2 text-sm">
                <Checkbox
                  aria-label={`Select ${r.payeeName ?? r.rawPayee ?? "receipt"}`}
                  checked={picked.has(r.id)}
                  onCheckedChange={(v) => toggle(r.id, v === true)}
                />
                <span className="min-w-0 flex-1 truncate">{r.payeeName ?? r.rawPayee}</span>
                <span className="text-muted-foreground">{r.date}</span>
                <Money
                  minor={r.amount}
                  currency={r.currency}
                  decimals={lookups.accounts.find((a) => a.id === r.accountId)?.decimals ?? lookups.base.decimals}
                />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {items.length === 0 ? (
        processing > 0 ? null : (
          <EmptyState anim="check-pop" title="Inbox zero. Treat yourself (within budget)." />
        )
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {at + 1} of {items.length}
              <span className="ml-2 hidden sm:inline">j next, k previous</span>
            </span>
            <div className="flex gap-1">
              <Button size="icon" variant="outline" aria-label="Previous draft (k)" disabled={at <= 0} onClick={() => move(-1)}>
                <ChevronLeftIcon />
              </Button>
              <Button size="icon" variant="outline" aria-label="Next draft (j)" disabled={at >= items.length - 1} onClick={() => move(1)}>
                <ChevronRightIcon />
              </Button>
            </div>
          </div>
          {current ? (
            <ReviewCard
              key={current.id}
              item={current}
              lookups={lookups}
              busy={pending}
              popped={popped === current.id}
              onConfirm={(e, s) => confirm(current, e, s)}
              onDiscard={() => discard(current)}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
