"use client";

import { ArchiveIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { celebrate } from "@/components/celebrate";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { StaggerList } from "@/components/motion";
import { PageHeader } from "@/components/page-header";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toMinor } from "@/lib/money";
import { archiveGoalAction, contributeAction, createGoalAction, deleteGoalAction, type GoalResult } from "./actions";

export type GoalDTO = {
  id: string;
  name: string;
  status: "active" | "achieved" | "archived";
  currency: string;
  decimals: number;
  deadline: string | null;
  linked: boolean;
  targetMinor: string;
  savedMinor: string;
  progressBps: number;
  requiredMonthlyMinor: string | null;
  monthlyPaceMinor: string;
  projected: { months: number; date: string } | null;
};

type AccountOption = { id: string; name: string; currency: string; decimals: number };

function Ring({ bps }: { bps: number }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(bps));
    return () => cancelAnimationFrame(t);
  }, [bps]);
  const pct = Math.round(bps / 100);
  return (
    <div className="relative size-28 shrink-0" role="img" aria-label={`${pct}% of target`}>
      <svg viewBox="0 0 100 100" className="size-full -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-primary/15" />
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - shown / 10_000)}
          className={`transition-[stroke-dashoffset] duration-1000 ease-out motion-reduce:transition-none stroke-primary`}
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-lg font-semibold tabular-nums">{pct}%</span>
    </div>
  );
}

function fmtDate(d: string) {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

function ContributeDialog({ goal, open, onOpenChange }: { goal: GoalDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [withdraw, setWithdraw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    let minor: bigint;
    try {
      minor = toMinor(amount, goal.decimals);
    } catch {
      return setError("Enter an amount like 25.00");
    }
    if (minor <= 0n) return setError("Enter an amount above zero");
    start(async () => {
      const r: GoalResult = await contributeAction({
        goalId: goal.id,
        amount: (withdraw ? -minor : minor).toString(),
        date: date || null,
        note: note.trim() || null,
      });
      if ("error" in r) return setError(r.error);
      setError(null);
      setAmount("");
      setNote("");
      onOpenChange(false);
      if (r.reached) {
        celebrate("confetti");
        toast.success(`${goal.name} reached. Do not spend it all at once.`);
      } else if (r.crossed.length > 0) toast.success(`${Math.max(...r.crossed)}% there.`);
      else toast.success(withdraw ? "Withdrawal recorded." : "Contribution recorded.");
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{withdraw ? "Take money out" : "Add to"} {goal.name}</DialogTitle>
          <DialogDescription>Amounts are in {goal.currency}.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`amt-${goal.id}`}>Amount</Label>
            <Input id={`amt-${goal.id}`} inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor={`dt-${goal.id}`}>Date</Label>
              <Input id={`dt-${goal.id}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`nt-${goal.id}`}>Note</Label>
              <Input id={`nt-${goal.id}`} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setWithdraw((w) => !w)}>
              {withdraw ? "Add instead" : "Withdraw instead"}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving..." : withdraw ? "Withdraw" : "Add"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GoalCard({ g }: { g: GoalDTO }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const done = g.status === "achieved" || g.progressBps >= 10_000;

  const act = (fn: () => Promise<GoalResult>, ok: string) =>
    start(async () => {
      const r = await fn();
      if ("error" in r) toast.error(r.error);
      else toast.success(ok);
    });

  return (
    <Card className={g.status === "archived" ? "opacity-60" : undefined}>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-4">
          <Ring bps={g.progressBps} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-medium">{g.name}</h2>
              {done ? <Badge>Reached</Badge> : null}
              {g.linked ? <Badge variant="outline">Follows account</Badge> : null}
              {g.status === "archived" ? <Badge variant="secondary">Archived</Badge> : null}
            </div>
            <p className="text-sm">
              <Money minor={g.savedMinor} currency={g.currency} decimals={g.decimals} /> of{" "}
              <Money minor={g.targetMinor} currency={g.currency} decimals={g.decimals} />
            </p>
            {g.deadline ? <p className="text-xs text-muted-foreground">By {fmtDate(g.deadline)}</p> : null}
          </div>
        </div>
        {!done ? (
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Needed per month</dt>
              <dd>{g.requiredMonthlyMinor ? <Money minor={g.requiredMonthlyMinor} currency={g.currency} decimals={g.decimals} /> : "No deadline set"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">At your pace</dt>
              <dd>{g.projected ? fmtDate(g.projected.date) : g.linked ? "Moves with the account" : "No pace yet"}</dd>
            </div>
          </dl>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {!g.linked && g.status !== "archived" ? (
            <Button size="sm" onClick={() => setOpen(true)}>
              <PlusIcon /> Contribute
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={pending} onClick={() => act(() => archiveGoalAction(g.id, g.status !== "archived"), g.status === "archived" ? "Goal restored." : "Goal archived.")}>
            <ArchiveIcon /> {g.status === "archived" ? "Restore" : "Archive"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="ghost" aria-label={`Delete ${g.name}`}>
                <Trash2Icon />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {g.name}?</AlertDialogTitle>
                <AlertDialogDescription>It goes to the trash. Contributions stay recorded.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction onClick={() => act(() => deleteGoalAction(g.id), "Goal deleted.")}>Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        <ContributeDialog goal={g} open={open} onOpenChange={setOpen} />
      </CardContent>
    </Card>
  );
}

function NewGoalDialog({
  open,
  onOpenChange,
  baseCurrency,
  baseDecimals,
  accounts,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  baseCurrency: string;
  baseDecimals: number;
  accounts: AccountOption[];
}) {
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [deadline, setDeadline] = useState("");
  const [accountId, setAccountId] = useState("none");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const linked = accounts.find((a) => a.id === accountId);
  const cur = linked?.currency ?? baseCurrency;
  const dec = linked?.decimals ?? baseDecimals;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    let minor: bigint;
    try {
      minor = toMinor(target, dec);
    } catch {
      return setError("Enter a target like 5000.00");
    }
    if (minor <= 0n) return setError("Target must be above zero");
    start(async () => {
      const r = await createGoalAction({
        name,
        targetAmount: minor.toString(),
        deadline: deadline || null,
        accountId: linked ? linked.id : null,
        currency: cur,
      });
      if ("error" in r) return setError(r.error);
      setError(null);
      setName("");
      setTarget("");
      setDeadline("");
      setAccountId("none");
      onOpenChange(false);
      toast.success("Goal added.");
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New goal</DialogTitle>
          <DialogDescription>A number, optionally a date. The page does the nagging.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="g-name">Name</Label>
            <Input id="g-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Emergency fund" required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="g-target">Target ({cur})</Label>
              <Input id="g-target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="5000.00" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="g-deadline">Deadline</Label>
              <Input id="g-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="g-account">Track an account</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="g-account" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No, I will add contributions myself</SelectItem>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Saving..." : "Add goal"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GoalsView({
  goals,
  baseCurrency,
  baseDecimals,
  accounts,
}: {
  goals: GoalDTO[];
  baseCurrency: string;
  baseDecimals: number;
  accounts: AccountOption[];
}) {
  const [open, setOpen] = useState(false);
  const add = (
    <Button onClick={() => setOpen(true)}>
      <PlusIcon /> New goal
    </Button>
  );
  return (
    <div className="space-y-6">
      <PageHeader title="Goals" description="Targets, with a progress ring to judge you." actions={add} />
      {goals.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="empty-wallet" title="No goals. Ambition not detected." body="Add a target and a deadline. The ring fills as you save." action={add} />
          </CardContent>
        </Card>
      ) : (
        <StaggerList className="grid gap-4 md:grid-cols-2">
          {goals.map((g) => (
            <GoalCard key={g.id} g={g} />
          ))}
        </StaggerList>
      )}
      <NewGoalDialog open={open} onOpenChange={setOpen} baseCurrency={baseCurrency} baseDecimals={baseDecimals} accounts={accounts} />
    </div>
  );
}
