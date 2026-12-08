"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BookOpenIcon, HandCoinsIcon, UserPlusIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addContactAction } from "./actions";
import type { AccountOption, CategoryOption, ContactDTO } from "./dto";
import { LedgerSheet } from "./ledger-sheet";
import { SettleDialog } from "./settle-dialog";
import { SharedExpenseDialog } from "./shared-expense-dialog";

export function AddContactDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await addContactAction({ name, email });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      setOpen(false);
      setName("");
      setEmail("");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <UserPlusIcon /> Add contact
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New contact</DialogTitle>
            <DialogDescription>No login needed. They never find out you are keeping score.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="ct-name">Name</Label>
            <Input id="ct-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ct-email">Email (optional)</Label>
            <Input id="ct-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={pending || !name.trim()}>
              {pending ? "Saving..." : "Add contact"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ContactsPanel({
  contacts,
  accounts,
  categories,
  today,
  baseCurrency,
}: {
  contacts: ContactDTO[];
  accounts: AccountOption[];
  categories: CategoryOption[];
  today: string;
  baseCurrency: string;
}) {
  const [settling, setSettling] = useState<ContactDTO | null>(null);
  const [viewing, setViewing] = useState<ContactDTO | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <SharedExpenseDialog contacts={contacts} accounts={accounts} categories={categories} today={today} baseCurrency={baseCurrency} />
        <AddContactDialog />
      </div>

      {contacts.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="sad-piggy" title="No IOUs. Friends still pending." body="Add a contact to start splitting things." action={<AddContactDialog />} />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {contacts.map((c) => (
            <Card key={c.id}>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{c.name}</p>
                    {c.email ? <p className="truncate text-xs text-muted-foreground">{c.email}</p> : null}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button variant="ghost" size="sm" onClick={() => setViewing(c)} aria-label={`Ledger for ${c.name}`}>
                      <BookOpenIcon /> Ledger
                    </Button>
                    <Button variant="outline" size="sm" disabled={c.balances.length === 0} onClick={() => setSettling(c)}>
                      <HandCoinsIcon /> Settle
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c.balances.length === 0 ? (
                    <Badge variant="outline">All square</Badge>
                  ) : (
                    c.balances.map((b) => {
                      const owedToMe = BigInt(b.balance) > 0n;
                      return (
                        <Badge
                          key={b.currency}
                          variant="outline"
                          className={owedToMe ? "border-primary/40 bg-primary/10 text-primary" : "border-destructive/40 bg-destructive/10 text-destructive"}
                        >
                          {owedToMe ? "owes you " : "you owe "}
                          <Money minor={b.balance.replace("-", "")} currency={b.currency} decimals={b.decimals} />
                        </Badge>
                      );
                    })
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <SettleDialog contact={settling} accounts={accounts} onClose={() => setSettling(null)} />
      <LedgerSheet contact={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
