"use client";

import { useEffect, useState } from "react";
import { CheckIcon, ShieldQuestionIcon, XIcon } from "lucide-react";
import { approveAction, rejectAction } from "@/app/(app)/agent/actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DiffTable } from "./diff-table";
import type { ApprovalCardData } from "./types";

export function useCountdown(expiresAt?: string | null): { label: string; expired: boolean } {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (!expiresAt) return { label: "", expired: false };
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return { label: "Expired", expired: true };
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return { label: h > 0 ? `Expires in ${h}h ${m}m` : `Expires in ${m}m ${s % 60}s`, expired: false };
}

type State = "idle" | "working" | "approved" | "rejected";

/** Approval with a before/after preview and Approve/Reject. Used in chat and in the Approvals tab. */
export function ApprovalCard({ approval, onDecided, compact }: { approval: ApprovalCardData; onDecided?: (id: string, result: "approved" | "rejected") => void; compact?: boolean }) {
  const [state, setState] = useState<State>("idle");
  const [error, setError] = useState<string | null>(null);
  const { label, expired } = useCountdown(approval.expiresAt);
  const p = approval.payload;
  const bulk = p?.reason === "bulk" || p?.reason === "untrusted";

  async function decide(kind: "approve" | "reject") {
    setState("working");
    setError(null);
    const res = kind === "approve" ? await approveAction(approval.id) : await rejectAction(approval.id);
    if (!res.ok) {
      setState("idle");
      setError(res.error ?? "Something went wrong. Try again.");
      return;
    }
    const result = kind === "approve" ? "approved" : "rejected";
    setState(result);
    onDecided?.(approval.id, result);
  }

  return (
    <div className="space-y-3 rounded-lg border bg-card p-3 text-card-foreground" data-testid="approval-card">
      <div className="flex items-start gap-2">
        <ShieldQuestionIcon className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{approval.summary}</p>
          {p?.rationale ? <p className="text-xs text-muted-foreground">Why: {p.rationale}</p> : null}
          {bulk && p?.reason === "untrusted" ? <p className="text-xs text-muted-foreground">Needs your OK because the agent read untrusted text first.</p> : null}
        </div>
      </div>
      {!compact && p?.preview ? <DiffTable before={p.preview.current ?? null} after={p.preview.proposed} /> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {state === "approved" ? (
        <p className="flex items-center gap-1 text-sm text-primary" role="status">
          <CheckIcon className="size-4" /> Approved and done.
        </p>
      ) : state === "rejected" ? (
        <p className="flex items-center gap-1 text-sm text-muted-foreground" role="status">
          <XIcon className="size-4" /> Rejected. Nothing changed.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={state === "working" || expired} onClick={() => decide("approve")}>
            {state === "working" ? "Working..." : "Approve"}
          </Button>
          <Button size="sm" variant="outline" disabled={state === "working" || expired} onClick={() => decide("reject")}>
            Reject
          </Button>
          {label ? <span className={cn("text-xs", expired ? "text-destructive" : "text-muted-foreground")}>{label}</span> : null}
        </div>
      )}
    </div>
  );
}
