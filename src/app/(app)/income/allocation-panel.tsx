"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { deleteAllocationRuleAction } from "./actions";
import { AllocationApply } from "./allocation-apply";
import { AllocationDialog } from "./allocation-dialog";
import { targetSummary } from "./income-model";
import type { RuleItem, SourceItem } from "./income-tabs";

type Option = { id: string; label: string };

export function AllocationPanel({
  sources,
  rules,
  accounts,
  budgetCategories,
  recentIncome,
}: {
  sources: SourceItem[];
  rules: RuleItem[];
  accounts: { id: string; label: string; currency: string }[];
  budgetCategories: Option[];
  recentIncome: { id: string; label: string; amount: string; currency: string; decimals: number }[];
}) {
  const [editing, setEditing] = useState<RuleItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<RuleItem | null>(null);
  const [busy, setBusy] = useState(false);

  const targetLabels = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of budgetCategories) m.set(`budget_category:${b.id}`, b.label);
    for (const a of accounts) m.set(`account:${a.id}`, a.label);
    return m;
  }, [budgetCategories, accounts]);

  const remove = async (r: RuleItem) => {
    setBusy(true);
    try {
      const res = await deleteAllocationRuleAction(r.id);
      if (!res.ok) toast.error(res.error);
      else toast.success("Allocation deleted");
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Where each paycheck goes, in order. Remainder is Unassigned.</p>
          <Button size="sm" onClick={() => setCreating(true)} disabled={sources.length === 0}>
            <Plus className="size-4" aria-hidden />
            New allocation
          </Button>
        </div>

        {sources.length === 0 ? (
          <EmptyState anim="coin-drop" title="Add an income source first" body="Allocation rules hang off a source. Add one on the Sources tab." />
        ) : rules.length === 0 ? (
          <EmptyState
            anim="coin-drop"
            title="Nothing assigned yet"
            body="Make a rule, then preview it on a real paycheck before applying."
            action={
              <Button size="sm" onClick={() => setCreating(true)}>
                New allocation
              </Button>
            }
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {rules.map((r) => {
              const decimals = sources.find((s) => s.id === r.incomeSourceId)?.decimals ?? 2;
              return (
                <li key={r.id}>
                  <Card className={r.enabled ? "h-full" : "h-full opacity-60"}>
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{r.name}</p>
                          <p className="text-xs text-muted-foreground">From {r.sourceName}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Badge variant={r.mode === "auto" ? "default" : "outline"}>{r.mode === "auto" ? "Auto" : "Confirm"}</Badge>
                          {!r.enabled ? <Badge variant="secondary">Off</Badge> : null}
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                            <Pencil className="size-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`Delete ${r.name}`} onClick={() => setPendingDelete(r)}>
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </div>
                      <ol className="space-y-1 text-sm">
                        {r.targets.map((t, i) => (
                          <li key={i} className="flex justify-between gap-3">
                            <span className="min-w-0 truncate">
                              {i + 1}. {t.kind === "goal" ? "Goal" : (targetLabels.get(`${t.kind}:${t.targetId}`) ?? "Missing target")}
                            </span>
                            <span className="shrink-0 text-muted-foreground tabular-nums">{targetSummary(t, decimals)}</span>
                          </li>
                        ))}
                      </ol>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AllocationApply
        recentIncome={recentIncome}
        ruleOptions={rules.filter((r) => r.enabled).map((r) => ({ id: r.id, label: r.name }))}
      />

      <AllocationDialog
        open={creating}
        onOpenChange={setCreating}
        initial={null}
        sources={sources}
        accounts={accounts}
        budgetCategories={budgetCategories}
      />
      <AllocationDialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        initial={editing}
        sources={sources}
        accounts={accounts}
        budgetCategories={budgetCategories}
      />

      <AlertDialog open={pendingDelete !== null} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this allocation?</AlertDialogTitle>
            <AlertDialogDescription>{pendingDelete?.name}. Income already allocated keeps its amounts until reversed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                const r = pendingDelete;
                setPendingDelete(null);
                if (r) void remove(r);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
