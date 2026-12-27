"use client";

import { GitMerge, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { EmptyState } from "@/components/empty-state";
import { StaggerList } from "@/components/motion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  addPayeeAliasAction,
  mergePayeesAction,
  removePayeeAliasAction,
  updatePayeeDefaultCategoryAction,
} from "./actions";
import { MergeDialog } from "./merge-dialog";
import { notify } from "./notify";
import { NONE, type FlatCategory, type PayeeNode } from "./types";

export function PayeesPanel({ payees, categories }: { payees: PayeeNode[]; categories: FlatCategory[] }) {
  const [merge, setMerge] = useState<PayeeNode | null>(null);

  if (payees.length === 0) {
    return (
      <Card>
        <CardContent>
          <EmptyState
            anim="sad-piggy"
            title="No payees yet. They appear when transactions do."
            body="Payees group bank strings like SPINNEYS DUBAI 0231 under one name."
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Payees</CardTitle>
          <CardDescription>Aliases match bank strings. A default category fills in new transactions.</CardDescription>
        </CardHeader>
        <CardContent>
          <StaggerList className="space-y-3">
            {payees.map((payee) => (
              <PayeeRow
                key={payee.id}
                payee={payee}
                categories={categories}
                onMerge={() => setMerge(payee)}
              />
            ))}
          </StaggerList>
        </CardContent>
      </Card>

      <MergeDialog
        open={merge !== null}
        onOpenChange={(o) => !o && setMerge(null)}
        source={merge ? { id: merge.id, name: merge.name } : null}
        noun="payee"
        options={payees.filter((p) => p.id !== merge?.id).map((p) => ({ id: p.id, name: p.name }))}
        onMerge={mergePayeesAction}
      />
    </>
  );
}

function PayeeRow({
  payee,
  categories,
  onMerge,
}: {
  payee: PayeeNode;
  categories: FlatCategory[];
  onMerge: () => void;
}) {
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);

  async function addAlias(e: FormEvent) {
    e.preventDefault();
    if (!alias.trim()) return;
    setBusy(true);
    const ok = await notify(addPayeeAliasAction(payee.id, alias.trim()), "Alias added");
    setBusy(false);
    if (ok) setAlias("");
  }

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{payee.name}</span>
        <Badge variant="secondary" title="Transactions using this payee">
          {payee.usageCount}
        </Badge>
        <Button variant="ghost" size="icon" aria-label={`Merge ${payee.name}`} onClick={onMerge}>
          <GitMerge />
        </Button>
      </div>

      <Select
        value={payee.defaultCategoryId ?? NONE}
        onValueChange={(v) =>
          void notify(updatePayeeDefaultCategoryAction(payee.id, v === NONE ? null : v), "Default category saved")
        }
      >
        <SelectTrigger className="w-full" aria-label={`Default category for ${payee.name}`}>
          <SelectValue placeholder="No default category" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>No default category</SelectItem>
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="flex flex-wrap gap-1.5">
        {payee.aliases.length === 0 ? (
          <span className="text-xs text-muted-foreground">No aliases.</span>
        ) : null}
        {payee.aliases.map((a) => (
          <Badge key={a.id} variant="outline" className="gap-1 pr-1">
            {a.alias}
            <button
              type="button"
              aria-label={`Remove alias ${a.alias}`}
              className="rounded-sm p-0.5 hover:bg-secondary"
              onClick={() => void notify(removePayeeAliasAction(a.id), "Alias removed")}
            >
              <X className="size-3" />
            </button>
          </Badge>
        ))}
      </div>

      <form onSubmit={addAlias} className="flex gap-2">
        <Input
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          placeholder="Add alias, e.g. SPINNEYS DUBAI"
          aria-label={`Add alias for ${payee.name}`}
          maxLength={120}
        />
        <Button type="submit" variant="outline" disabled={busy || !alias.trim()}>
          <Plus />
          Add
        </Button>
      </form>
    </div>
  );
}
