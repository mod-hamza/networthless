"use client";

import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AccountForm } from "./account-form";
import { type AccountFormValues, EMPTY_FORM } from "./shared";

/** Opens the account form in a dialog. Without accountId it creates; with it, it edits. */
export function AccountDialog({
  accountId,
  initial,
  baseCurrency,
  label,
}: {
  accountId?: string;
  initial?: AccountFormValues;
  baseCurrency?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const editing = accountId !== undefined;
  const start = initial ?? { ...EMPTY_FORM, currency: baseCurrency ?? EMPTY_FORM.currency };
  return (
    <>
      <Button variant={editing ? "outline" : "default"} onClick={() => setOpen(true)}>
        {editing ? <Pencil className="size-4" /> : <Plus className="size-4" />}
        {label ?? (editing ? "Edit" : "New account")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit account" : "New account"}</DialogTitle>
            <DialogDescription>
              {editing ? "Type and currency stay as they are." : "Add one account. Balances go in as amounts, not as guesses."}
            </DialogDescription>
          </DialogHeader>
          {open ? <AccountForm accountId={accountId} initial={start} onDone={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
