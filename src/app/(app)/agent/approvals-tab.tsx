"use client";

import { useState } from "react";
import { ApprovalCard } from "@/components/agent/approval-card";
import type { ApprovalRowData } from "@/components/agent/types";
import { EmptyState } from "@/components/empty-state";
import { listApprovalsAction } from "./actions";

export function ApprovalsTab({ initial }: { initial: ApprovalRowData[] }) {
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    const r = await listApprovalsAction();
    if ("error" in r) setError(r.error);
    else setRows(r.rows);
  }

  if (rows.length === 0) {
    return <EmptyState anim="empty-wallet" title="Nothing waiting" body="When the agent wants to change something, it lands here for your OK." />;
  }
  return (
    <div className="space-y-3">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {rows.map((r) => (
        <div key={r.id} className="space-y-1">
          <p className="text-xs text-muted-foreground">
            From {r.source}: &ldquo;{r.prompt.length > 120 ? `${r.prompt.slice(0, 120)}...` : r.prompt}&rdquo;
          </p>
          <ApprovalCard approval={r} onDecided={() => void refresh()} />
        </div>
      ))}
    </div>
  );
}
