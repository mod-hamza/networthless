"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { DiffTable } from "@/components/agent/diff-table";
import type { ConflictData, RollbackOutcome, RunDetailData, RunRowData } from "@/components/agent/types";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getRunAction, listRunsAction, rollbackRecordAction, rollbackSetAction } from "./actions";

const SOURCES = ["web", "voice", "telegram", "mcp"];
const STATUSES = ["running", "completed", "failed", "awaiting_approval", "cancelled"];
const ALL = "all";
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "-");
const label = (s: string) => s.replace(/_/g, " ");

function statusVariant(s: string): "default" | "secondary" | "outline" | "destructive" {
  return s === "failed" ? "destructive" : s === "completed" ? "secondary" : "outline";
}

type Pending = { kind: "set"; id: string } | { kind: "record"; id: string };

export function ActivityTab() {
  const [source, setSource] = useState(ALL);
  const [status, setStatus] = useState(ALL);
  const [rows, setRows] = useState<RunRowData[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void listRunsAction({ source: source === ALL ? undefined : source, status: status === ALL ? undefined : status }).then((r) => {
      if (!alive) return;
      if ("error" in r) setError(r.error);
      else {
        setError(null);
        setRows(r.rows);
      }
    });
    return () => {
      alive = false;
    };
  }, [source, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger aria-label="Filter by source" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {SOURCES.map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="Filter by status" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {label(s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {rows && rows.length === 0 ? (
        <EmptyState anim="empty-wallet" title="Nothing logged" body="The agent has been suspiciously well behaved. Or it has not run yet." />
      ) : null}
      <ul className="divide-y rounded-lg border">
        {(rows ?? []).map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => setOpenId(r.id)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{r.prompt}</p>
                <p className="text-xs text-muted-foreground">{fmt(r.createdAt)}</p>
              </div>
              <Badge variant="outline">{r.source}</Badge>
              <Badge variant={statusVariant(r.status)}>{label(r.status)}</Badge>
            </button>
          </li>
        ))}
      </ul>
      <RunDialog id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function RunDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const [detail, setDetail] = useState<RunDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<{ pending: Pending; list: ConflictData[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (runId: string) => {
    const r = await getRunAction(runId);
    if ("error" in r) setError(r.error);
    else {
      setError(null);
      setDetail(r.detail);
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    setError(null);
    if (id) void load(id);
  }, [id, load]);

  async function rollback(p: Pending, opts: { force?: boolean; skip?: string[] } = {}) {
    setBusy(true);
    const r = p.kind === "set" ? await rollbackSetAction({ id: p.id, ...opts }) : await rollbackRecordAction({ id: p.id, force: opts.force });
    setBusy(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    handleOutcome(p, r.outcome);
  }

  function handleOutcome(p: Pending, o: RollbackOutcome) {
    if (!o.applied) {
      setConflicts({ pending: p, list: o.conflicts });
      return;
    }
    setConflicts(null);
    toast.success(o.restored === 1 ? "Rolled back 1 record" : `Rolled back ${o.restored} records`);
    if (id) void load(id);
  }

  return (
    <>
      <Dialog open={Boolean(id)} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Run detail</DialogTitle>
            <DialogDescription>{detail ? `${detail.run.source} - ${fmt(detail.run.createdAt)}${detail.run.model ? ` - ${detail.run.model}` : ""}` : "Loading..."}</DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {detail ? (
            <div className="space-y-5">
              <section className="space-y-1">
                <h3 className="text-sm font-medium">Prompt</h3>
                <p className="whitespace-pre-wrap text-sm">{detail.run.prompt}</p>
              </section>
              {detail.run.finalAnswer ? (
                <section className="space-y-1">
                  <h3 className="text-sm font-medium">Answer</h3>
                  <p className="whitespace-pre-wrap text-sm">{detail.run.finalAnswer}</p>
                </section>
              ) : null}
              {detail.run.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {detail.run.error}
                </p>
              ) : null}
              <section className="space-y-2">
                <h3 className="text-sm font-medium">Tool calls ({detail.toolCalls.length})</h3>
                <ul className="space-y-2">
                  {detail.toolCalls.map((t) => (
                    <li key={t.id} className="rounded-md border p-2 text-sm">
                      <div className="flex items-center gap-2">
                        <code className="text-xs">{t.tool}</code>
                        {t.isWrite ? <Badge variant="secondary">write</Badge> : null}
                        {t.error ? <Badge variant={t.error === "awaiting approval" ? "outline" : "destructive"}>{t.error}</Badge> : null}
                      </div>
                      {t.rationale ? <p className="mt-1 text-xs text-muted-foreground">Why: {t.rationale}</p> : null}
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-muted-foreground">Input and output</summary>
                        <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify({ input: t.input, output: t.output }, null, 2)}</pre>
                      </details>
                    </li>
                  ))}
                </ul>
              </section>
              {detail.changeSets.map((cs) => (
                <section key={cs.id} className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">Changes ({cs.records.length})</h3>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void rollback({ kind: "set", id: cs.id })}>
                      Rollback set
                    </Button>
                  </div>
                  {cs.records.map((rec) => (
                    <div key={rec.id} className="space-y-1.5 rounded-md border p-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm">
                          <span className="font-medium">{rec.op}</span> {rec.entity}
                        </p>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void rollback({ kind: "record", id: rec.id })}>
                          Rollback
                        </Button>
                      </div>
                      <DiffTable before={rec.before} after={rec.after} />
                    </div>
                  ))}
                </section>
              ))}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(conflicts)} onOpenChange={(o) => !o && setConflicts(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>These records changed since</DialogTitle>
            <DialogDescription>Someone or something edited them after the agent did. Rolling back would overwrite that.</DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-sm">
            {conflicts?.list.map((c) => (
              <li key={c.recordId} className="rounded border px-2 py-1">
                {c.entity} changed {fmt(c.changedAt)} by {c.changedBy}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConflicts(null)}>
              Cancel
            </Button>
            {conflicts?.pending.kind === "set" ? (
              <Button variant="outline" disabled={busy} onClick={() => conflicts && void rollback(conflicts.pending, { skip: conflicts.list.map((c) => c.recordId) })}>
                Skip these
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setConflicts(null)}>
                Skip
              </Button>
            )}
            <Button variant="destructive" disabled={busy} onClick={() => conflicts && void rollback(conflicts.pending, { force: true })}>
              Rollback anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
