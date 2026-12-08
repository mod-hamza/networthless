"use client";

import { useEffect, useState } from "react";
import { Money } from "@/components/money";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/skeleton";
import { ledgerAction } from "./actions";
import type { ContactDTO, LedgerEntryDTO } from "./dto";

export function LedgerSheet({ contact, onClose }: { contact: ContactDTO | null; onClose: () => void }) {
  return (
    <Sheet open={contact !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <SheetContent className="overflow-y-auto p-4">
        {contact ? <LedgerBody key={contact.id} contact={contact} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function LedgerBody({ contact }: { contact: ContactDTO }) {
  const [entries, setEntries] = useState<LedgerEntryDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void ledgerAction(contact.id).then((r) => {
      if (!live) return;
      if (r.error !== undefined) setError(r.error);
      else setEntries(r.entries);
    });
    return () => {
      live = false;
    };
  }, [contact.id]);

  return (
    <>
      <SheetHeader className="p-0">
        <SheetTitle>{contact.name}</SheetTitle>
        <SheetDescription>Every IOU and settlement, newest first. Currencies are never netted.</SheetDescription>
      </SheetHeader>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : entries === null ? (
        <Skeleton className="h-24 w-full" />
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ul className="divide-y text-sm">
          {entries.map((e) => (
            <li key={`${e.kind}-${e.id}`} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{e.description}</p>
                <p className="text-xs text-muted-foreground">
                  {e.date} {e.kind === "settlement" ? "- settlement" : ""}
                </p>
              </div>
              <div className="text-right">
                <Money
                  minor={e.delta}
                  currency={e.currency}
                  decimals={e.decimals}
                  signed
                  className={BigInt(e.delta) > 0n ? "text-primary" : "text-destructive"}
                />
                <p className="text-xs text-muted-foreground">
                  Balance <Money minor={e.balanceAfter} currency={e.currency} decimals={e.decimals} signed />
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
