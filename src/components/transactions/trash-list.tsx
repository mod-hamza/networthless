"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { restoreFromTrash } from "@/app/(app)/trash/actions";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { TxAmount, categoryLabel, payeeLabel } from "./shared";
import type { Lookups, TxRow } from "./types";

export function TrashList({ rows, lookups }: { rows: TxRow[]; lookups: Lookups }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);

  const restore = (id: string) => {
    setBusy(id);
    start(async () => {
      const r = await restoreFromTrash(id);
      setBusy(null);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success("Restored");
      router.refresh();
    });
  };

  if (rows.length === 0) {
    return <EmptyState anim="empty-wallet" title="Trash is empty." body="Nothing deleted lately. Items you delete stay here for 30 days." />;
  }
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.id}>
          <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <span className="block truncate font-medium">{payeeLabel(r)}</span>
              <p className="truncate text-sm text-muted-foreground">
                {r.date} · {categoryLabel(r, lookups)} · {r.accountName}
                {r.deletedAt ? ` · deleted ${r.deletedAt.slice(0, 10)}` : ""}
              </p>
            </div>
            <TxAmount row={r} lookups={lookups} className="text-base font-medium" />
            <Button size="sm" variant="outline" disabled={pending && busy === r.id} onClick={() => restore(r.id)}>
              Restore
            </Button>
          </Card>
        </li>
      ))}
    </ul>
  );
}
