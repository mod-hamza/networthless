"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { confirmDraft, discardDraft } from "@/app/(app)/review/actions";
import { celebrate } from "@/components/celebrate";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge, TxAmount, categoryLabel, payeeLabel } from "./shared";
import type { Lookups, TxRow } from "./types";

export function ReviewList({ rows, lookups }: { rows: TxRow[]; lookups: Lookups }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);

  const act = (id: string, kind: "confirm" | "discard") => {
    setBusy(id);
    start(async () => {
      const r = kind === "confirm" ? await confirmDraft(id) : await discardDraft(id);
      setBusy(null);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success(kind === "confirm" ? "Confirmed" : "Discarded");
      if (kind === "confirm" && rows.length === 1) celebrate("coin");
      router.refresh();
    });
  };

  if (rows.length === 0) {
    return <EmptyState anim="check-pop" title="Inbox zero. Treat yourself (within budget)." />;
  }
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.id}>
          <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{payeeLabel(r)}</span>
                <StatusBadge status={r.status} />
              </div>
              <p className="truncate text-sm text-muted-foreground">
                {r.date} · {categoryLabel(r, lookups)} · {r.accountName}
              </p>
            </div>
            <TxAmount row={r} lookups={lookups} className="text-base font-medium" />
            <div className="flex gap-2">
              <Button size="sm" disabled={pending && busy === r.id} onClick={() => act(r.id, "confirm")}>
                Confirm
              </Button>
              <Button size="sm" variant="outline" disabled={pending && busy === r.id} onClick={() => act(r.id, "discard")}>
                Discard
              </Button>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}
