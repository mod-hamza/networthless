"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  listDuplicatesAction,
  resolveDuplicateAction,
  type DuplicateItem,
} from "@/app/(app)/insights/actions";
import { Money } from "@/components/money";
import { Button } from "@/components/ui/button";

/**
 * "Possible duplicate" banner for the transaction detail sheet. Renders nothing when there are no open candidates.
 * `decimals` is the minor-unit exponent of the transaction currency. `onResolved` runs after any resolution.
 */
export function DuplicateBanner({
  transactionId,
  decimals,
  onResolved,
}: {
  transactionId: string;
  decimals: number;
  onResolved?: (action: "merge" | "keep_both" | "dismiss", removedTransactionId: string | null) => void;
}) {
  const router = useRouter();
  const [items, setItems] = useState<DuplicateItem[]>([]);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const r = await listDuplicatesAction(transactionId);
    setItems("items" in r ? r.items : []);
  }, [transactionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const resolve = (item: DuplicateItem, action: "merge" | "keep_both" | "dismiss") =>
    start(async () => {
      const r = await resolveDuplicateAction(item.candidateId, action);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success(action === "merge" ? "Merged" : action === "keep_both" ? "Kept both" : "Dismissed");
      await load();
      onResolved?.(action, r.removedTransactionId);
      router.refresh();
    });

  if (items.length === 0) return null;
  return (
    <div className="space-y-2" role="region" aria-label="Possible duplicates">
      {items.map((it) => (
        <div key={it.candidateId} className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">Possible duplicate</p>
          <p className="mt-0.5 text-muted-foreground">
            Same account and amount (<Money minor={it.other.amount} currency={it.other.currency} decimals={decimals} />) on{" "}
            {it.other.date}
            {it.other.payee ? `, ${it.other.payee}` : ""}.{" "}
            {it.isNewer ? "Merging removes this one." : "Merging removes the newer one."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={() => resolve(it, "merge")}>
              Merge
            </Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => resolve(it, "keep_both")}>
              Keep both
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => resolve(it, "dismiss")}>
              Dismiss
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
