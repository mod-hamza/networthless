"use client";

import { FileDownIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { deleteReportAction } from "./actions";

export type SavedItem = { id: string; name: string; chartType: string; shared: boolean; summary: string };

export function SavedList({ items }: { items: SavedItem[] }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<SavedItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const remove = () => {
    if (!confirm) return;
    const id = confirm.id;
    start(async () => {
      const r = await deleteReportAction(id);
      if (!r.ok) setError(r.error);
      else router.refresh();
      setConfirm(null);
    });
  };

  return (
    <>
      {error ? (
        <p role="alert" className="mb-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ul className="space-y-2">
        {items.map((r) => (
          <li key={r.id}>
            <Card className="flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <Link href={`/reports/${r.id}`} className="font-medium underline-offset-4 hover:underline">
                  {r.name}
                </Link>
                <p className="truncate text-xs text-muted-foreground">{r.summary}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{r.chartType}</Badge>
                {r.shared ? <Badge variant="secondary">Shared</Badge> : null}
                <Button asChild variant="outline" size="sm">
                  <a href={`/api/reports/${r.id}/pdf`} download>
                    <FileDownIcon /> Export PDF
                  </a>
                </Button>
                <Button variant="ghost" size="icon" aria-label={`Delete ${r.name}`} onClick={() => setConfirm(r)}>
                  <Trash2Icon />
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this report?</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.name} will be removed. Your transactions are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={remove} disabled={pending}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
