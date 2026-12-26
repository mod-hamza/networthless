"use client";

import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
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
import { Switch } from "@/components/ui/switch";
import { deleteRuleAction, reorderRulesAction, setRuleEnabledAction } from "./actions";
import { RuleDialog, type RuleDialogInitial, type RuleDialogOptions } from "./rule-dialog";
import { ACTION_LABELS, describeCondition, type ActionType, type RulePrefill } from "./rule-model";
import type { RuleAction, RuleConditions } from "@/lib/rules/match";

export type RuleItem = RuleDialogInitial & { position: number };

export type RuleNames = {
  categories: Record<string, string>;
  tags: Record<string, string>;
  projects: Record<string, string>;
  accounts: Record<string, string>;
};

type Props = {
  rules: RuleItem[];
  options: RuleDialogOptions;
  names: RuleNames;
  /** From ?payee= & ?category=; opens the new-rule dialog on load. */
  prefill?: RulePrefill;
};

function conditionList(conditions: unknown): { field: string; op: string; value: unknown }[] {
  const c = (conditions ?? {}) as Partial<RuleConditions>;
  return ("all" in c ? c.all : "any" in c ? c.any : undefined) ?? [];
}

function describeAction(a: RuleAction, names: RuleNames): string {
  const label = ACTION_LABELS[a.type as ActionType];
  switch (a.type) {
    case "set_category":
      return `${label}: ${names.categories[a.value] ?? "missing"}`;
    case "add_tags":
      return `${label}: ${a.value.map((t) => names.tags[t] ?? "missing").join(", ")}`;
    case "set_payee":
      return `${label}: ${a.value}`;
    case "set_project":
      return `${label}: ${names.projects[a.value] ?? "missing"}`;
    case "link_loan_payment":
      return `${label}: ${names.accounts[a.value] ?? "missing"}`;
    default:
      return label;
  }
}

export function RulesList({ rules, options, names, prefill }: Props) {
  const [editing, setEditing] = useState<RuleDialogInitial | null>(null);
  const [creating, setCreating] = useState(prefill !== undefined);
  const [activePrefill, setActivePrefill] = useState(prefill);
  const [pendingDelete, setPendingDelete] = useState<RuleItem | null>(null);
  const [, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);

  const accountNames = useMemo(() => new Map(options.accounts.map((a) => [a.id, a.label])), [options.accounts]);

  const run = (id: string, fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okMsg?: string) => {
    setBusy(id);
    start(async () => {
      try {
        const res = await fn();
        if (!res.ok) toast.error(res.error);
        else if (okMsg) toast.success(okMsg);
      } catch {
        toast.error("Something went wrong. Try again.");
      } finally {
        setBusy(null);
      }
    });
  };

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= rules.length) return;
    const ids = rules.map((r) => r.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    run(rules[index].id, () => reorderRulesAction(ids));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Rules run top to bottom. The first match sets the transaction.</p>
        <Button onClick={() => setCreating(true)} size="sm">
          <Plus className="size-4" aria-hidden />
          New rule
        </Button>
      </div>

      {rules.length === 0 ? (
        <EmptyState
          anim="empty-wallet"
          title="No rules. Living dangerously."
          body="Rules sort transactions for you. Add one and it runs on new ones."
          action={
            <Button onClick={() => setCreating(true)} size="sm">
              New rule
            </Button>
          }
        />
      ) : (
        <ol className="space-y-3">
          {rules.map((r, i) => (
            <li key={r.id}>
              <Card className={r.enabled ? "" : "opacity-60"}>
                <CardContent className="flex gap-3 p-4">
                  <div className="flex flex-col gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label={`Move ${r.name} up`}
                      disabled={i === 0 || busy !== null}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label={`Move ${r.name} down`}
                      disabled={i === rules.length - 1 || busy !== null}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-medium">
                        <span className="mr-2 tabular-nums text-muted-foreground">{i + 1}.</span>
                        {r.name}
                      </p>
                      {!r.enabled ? <Badge variant="secondary">Off</Badge> : null}
                    </div>
                    <ul className="space-y-0.5 text-sm text-muted-foreground">
                      {conditionList(r.conditions).map((c, j) => (
                        <li key={j} className="truncate">
                          {describeCondition(c as Parameters<typeof describeCondition>[0], options.decimals, accountNames)}
                        </li>
                      ))}
                    </ul>
                    <ul className="space-y-0.5 text-sm">
                      {((r.actions ?? []) as RuleAction[]).map((a, j) => (
                        <li key={j} className="truncate">
                          {describeAction(a, names)}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-col items-end justify-between gap-2">
                    <Switch
                      aria-label={`Enable ${r.name}`}
                      checked={r.enabled}
                      disabled={busy !== null}
                      onCheckedChange={(v) => run(r.id, () => setRuleEnabledAction(r.id, v))}
                    />
                    <div className="flex">
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Delete ${r.name}`}
                        onClick={() => setPendingDelete(r)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}

      <RuleDialog
        open={creating}
        onOpenChange={(o) => {
          setCreating(o);
          if (!o) setActivePrefill(undefined);
        }}
        initial={null}
        options={options}
        prefill={activePrefill}
      />
      <RuleDialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} initial={editing} options={options} />

      <AlertDialog open={pendingDelete !== null} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this rule?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.name}. Transactions it already changed stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const r = pendingDelete;
                setPendingDelete(null);
                if (r) run(r.id, () => deleteRuleAction(r.id), "Rule deleted");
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
