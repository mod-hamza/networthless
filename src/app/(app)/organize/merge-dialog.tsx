"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ActionResult } from "./actions";
import { notify } from "./notify";

type Option = { id: string; name: string };

/** Pick a target; the source row is merged into it and removed from lists. */
export function MergeDialog({
  open,
  onOpenChange,
  source,
  noun,
  options,
  onMerge,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: Option | null;
  noun: string;
  options: Option[];
  onMerge: (sourceId: string, targetId: string) => Promise<ActionResult>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && source ? (
          <MergeForm source={source} noun={noun} options={options} onMerge={onMerge} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MergeForm({
  source,
  noun,
  options,
  onMerge,
  onDone,
}: {
  source: Option;
  noun: string;
  options: Option[];
  onMerge: (sourceId: string, targetId: string) => Promise<ActionResult>;
  onDone: () => void;
}) {
  const [targetId, setTargetId] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!targetId) return;
    setBusy(true);
    const ok = await notify(onMerge(source.id, targetId), `Merged into ${options.find((o) => o.id === targetId)?.name ?? noun}`);
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Merge {source.name}</DialogTitle>
        <DialogDescription>
          Every use of {source.name} moves to the {noun} you pick. {source.name} then goes away. This cannot be undone from here.
        </DialogDescription>
      </DialogHeader>
      {options.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other {noun} to merge into.</p>
      ) : (
        <Select value={targetId} onValueChange={setTargetId}>
          <SelectTrigger className="w-full">
            <SelectValue placeholder={`Pick a ${noun}`} />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <DialogFooter>
        <Button onClick={submit} disabled={busy || !targetId}>
          Merge
        </Button>
      </DialogFooter>
    </>
  );
}
