"use client";

import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { bulkAction, type BulkAction } from "@/app/(app)/transactions/actions";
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
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import type { Lookups } from "./types";

const NONE = "__none__";

function describe(a: BulkAction, lookups: Lookups): string {
  switch (a.kind) {
    case "category":
      return a.categoryId ? `set category to ${lookups.categories.find((c) => c.id === a.categoryId)?.label ?? "the chosen one"}` : "clear the category";
    case "tag":
      return `add tag ${lookups.tags.find((t) => t.id === a.tagId)?.name ?? ""}`;
    case "status":
      return `mark as ${a.status}`;
    case "delete":
      return "move to trash";
  }
}

export function BulkBar({ ids, lookups, onDone }: { ids: string[]; lookups: Lookups; onDone: () => void }) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const [action, setAction] = useState<BulkAction | null>(null);
  const [pending, start] = useTransition();

  const confirm = () => {
    if (!action) return;
    const a = action;
    start(async () => {
      const r = await bulkAction(ids, a);
      setAction(null);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success(
        a.kind === "delete" ? `${r.updated} moved to trash` : `${r.updated} updated${r.skipped ? `, ${r.skipped} skipped (splits or transfers)` : ""}`,
      );
      onDone();
      router.refresh();
    });
  };

  return (
    <>
      <motion.div
        initial={reduced ? false : { y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 80, opacity: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className="fixed inset-x-3 bottom-20 z-40 mx-auto flex max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-popover p-3 shadow-lg md:bottom-6"
        role="toolbar"
        aria-label="Bulk actions"
      >
        <span className="text-sm font-medium">{ids.length} selected</span>
        <Select value="" onValueChange={(v) => setAction({ kind: "category", categoryId: v === NONE ? null : v })}>
          <SelectTrigger className="h-8 w-36" aria-label="Categorize">
            <SelectValue placeholder="Categorize" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Uncategorized</SelectItem>
            {lookups.categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value="" onValueChange={(v) => setAction({ kind: "tag", tagId: v })} disabled={lookups.tags.length === 0}>
          <SelectTrigger className="h-8 w-32" aria-label="Add tag">
            <SelectValue placeholder="Add tag" />
          </SelectTrigger>
          <SelectContent>
            {lookups.tags.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value="" onValueChange={(v) => setAction({ kind: "status", status: v as "pending" | "cleared" })}>
          <SelectTrigger className="h-8 w-32" aria-label="Set status">
            <SelectValue placeholder="Set status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="cleared">Cleared</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="destructive" size="sm" onClick={() => setAction({ kind: "delete" })}>
          Delete
        </Button>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onDone}>
          Clear
        </Button>
      </motion.div>
      <AlertDialog open={action !== null} onOpenChange={(o) => !o && setAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Apply to {ids.length} transaction{ids.length === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will {action ? describe(action, lookups) : ""} for {ids.length} selected transaction{ids.length === 1 ? "" : "s"}.
              {action?.kind === "delete" ? " Deleted items stay in Trash for 30 days." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={pending} onClick={confirm}>
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
