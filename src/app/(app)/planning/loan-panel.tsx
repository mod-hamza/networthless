"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Progress } from "@/components/ui/progress";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cardCycleAction, simulateLoanAction } from "./actions";
import type { CardCycleDTO, LoanSimDTO } from "./dto";
import type { DebtOption } from "./debt-panel";
import { Field, fmtDate, monthsText, parseMinor } from "./ui";

function LoanSimulator({ loans }: { loans: DebtOption[] }) {
  const [id, setId] = useState(loans[0]?.id ?? "");
  const [extra, setExtra] = useState("");
  const [oneMonth, setOneMonth] = useState("");
  const [oneAmount, setOneAmount] = useState("");
  const [sim, setSim] = useState<LoanSimDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const loan = loans.find((l) => l.id === id);

  useEffect(() => {
    if (!loan) return;
    const em = extra.trim() === "" ? "0" : parseMinor(extra, loan.decimals);
    const oa = oneAmount.trim() === "" ? null : parseMinor(oneAmount, loan.decimals);
    const month = oneMonth.trim() === "" ? null : Number(oneMonth);
    if (em === null || (oneAmount.trim() !== "" && oa === null) || (month !== null && (!Number.isInteger(month) || month < 1))) return;
    const t = setTimeout(() => {
      start(async () => {
        const r = await simulateLoanAction({ accountId: loan.id, extraMonthly: em, oneOffMonth: month, oneOffAmount: oa });
        if ("error" in r) {
          setSim(null);
          return setError(r.error);
        }
        setError(null);
        setSim(r.data);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [loan, extra, oneMonth, oneAmount]);

  if (loans.length === 0) {
    return <EmptyState anim="check-pop" title="No loans." body="Add a loan or mortgage account with an APR and payment amount to simulate extra payments." />;
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="ln-acct" label="Loan">
          <Select value={id} onValueChange={setId}>
            <SelectTrigger id="ln-acct" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {loans.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field id="ln-extra" label={`Extra each month (${loan?.currency ?? ""})`}>
          <Input id="ln-extra" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" />
        </Field>
        <Field id="ln-month" label="One-off in month" hint="Optional. Month 1 is the next payment.">
          <Input id="ln-month" inputMode="numeric" value={oneMonth} onChange={(e) => setOneMonth(e.target.value)} placeholder="6" />
        </Field>
        <Field id="ln-one" label="One-off amount">
          <Input id="ln-one" inputMode="decimal" value={oneAmount} onChange={(e) => setOneAmount(e.target.value)} placeholder="0.00" />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}{" "}
          {loan ? (
            <Link href={`/accounts/${loan.id}`} className="underline">
              Open account
            </Link>
          ) : null}
        </p>
      ) : null}
      {sim ? (
        <div className={pending ? "space-y-4 opacity-70 transition-opacity" : "space-y-4 transition-opacity"}>
          {sim.nonAmortizing ? (
            <p className="text-sm text-destructive">The regular payment does not cover the interest, so this loan never shrinks without extra money.</p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label="New payoff date" hint={sim.baselinePayoffDate ? `Was ${fmtDate(sim.baselinePayoffDate)}` : "Was never"}>
              {sim.newPayoffDate ? fmtDate(sim.newPayoffDate) : "Never"}
            </StatCard>
            <StatCard label="Time saved" hint={sim.baselineMonths !== null ? `Baseline ${monthsText(sim.baselineMonths)}` : undefined}>
              {sim.monthsSaved === null ? "-" : monthsText(sim.monthsSaved)}
            </StatCard>
            <StatCard label="Interest saved" hint={sim.baselineInterest ? "Against the regular payment" : undefined}>
              {sim.interestSaved ? <Money minor={sim.interestSaved} currency={sim.currency} decimals={sim.decimals} /> : "-"}
            </StatCard>
          </div>
          <p className="text-xs text-muted-foreground">
            Owed <Money minor={sim.balance} currency={sim.currency} decimals={sim.decimals} /> at {sim.aprBps / 100}% APR, paying{" "}
            <Money minor={sim.payment} currency={sim.currency} decimals={sim.decimals} /> a month.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function CardCycle({ cards }: { cards: DebtOption[] }) {
  const [id, setId] = useState(cards[0]?.id ?? "");
  const [cycle, setCycle] = useState<CardCycleDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!id) return;
    start(async () => {
      const r = await cardCycleAction(id);
      if ("error" in r) {
        setCycle(null);
        return setError(r.error);
      }
      setError(null);
      setCycle(r.data);
    });
  }, [id]);

  if (cards.length === 0) {
    return <EmptyState anim="check-pop" title="No credit cards." body="Add a card with a statement day and due day to see its cycle." />;
  }

  const util = cycle?.utilizationBps ?? null;
  return (
    <div className="space-y-4">
      <Field id="cc-acct" label="Card" className="max-w-sm">
        <Select value={id} onValueChange={setId}>
          <SelectTrigger id="cc-acct" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {cards.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}{" "}
          <Button asChild variant="link" size="sm" className="h-auto p-0">
            <Link href={`/accounts/${id}`}>Open account</Link>
          </Button>
        </p>
      ) : null}
      {cycle ? (
        <div className={pending ? "space-y-4 opacity-70 transition-opacity" : "space-y-4 transition-opacity"}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="This cycle" hint={`Since ${fmtDate(cycle.lastStatementDate)}`}>
              <Money minor={cycle.currentCycleSpend} currency={cycle.currency} decimals={cycle.decimals} />
            </StatCard>
            <StatCard label="Statement balance" hint={`Closed ${fmtDate(cycle.lastStatementDate)}`}>
              <Money minor={cycle.statementBalance} currency={cycle.currency} decimals={cycle.decimals} />
            </StatCard>
            <StatCard label="Utilization" value={util === null ? undefined : util / 100} format={(n) => `${n.toFixed(1)}%`} hint={util === null ? "Set a credit limit" : undefined}>
              {util === null ? "-" : undefined}
            </StatCard>
            <StatCard label="Due in" hint={fmtDate(cycle.nextDueDate)}>
              {cycle.daysUntilDue} {cycle.daysUntilDue === 1 ? "day" : "days"}
            </StatCard>
          </div>
          {util !== null ? <Progress value={util / 100} aria-label="Credit utilization" /> : null}
          <p className="text-xs text-muted-foreground">
            Owed now <Money minor={cycle.balanceOwed} currency={cycle.currency} decimals={cycle.decimals} />. Next statement {fmtDate(cycle.nextStatementDate)}.
          </p>
        </div>
      ) : null}
    </div>
  );
}

export function LoanPanel({ debts }: { debts: DebtOption[] }) {
  const loans = debts.filter((d) => d.type !== "credit_card");
  const cards = debts.filter((d) => d.type === "credit_card");
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Extra payment simulator</CardTitle>
          <CardDescription>What an extra payment does to the payoff date and the interest bill.</CardDescription>
        </CardHeader>
        <CardContent>
          <LoanSimulator loans={loans} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Credit card cycle</CardTitle>
          <CardDescription>Spend since the last statement, what that statement was, and when it is due.</CardDescription>
        </CardHeader>
        <CardContent>
          <CardCycle cards={cards} />
        </CardContent>
      </Card>
    </div>
  );
}
