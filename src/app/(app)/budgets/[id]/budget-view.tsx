"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ArrowLeftRightIcon, ChevronLeftIcon, ChevronRightIcon, MoreHorizontalIcon, PlusIcon, SettingsIcon, SparklesIcon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { celebrate } from "@/components/celebrate";
import { Money, useHydratedPrivacy } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { fromMinor } from "@/lib/money";
import { cn } from "@/lib/utils";
import { recalculateAction, reverseMoveAction, setAllocationAction } from "../actions";
import { METHOD_LABEL, PERIOD_LABEL, type CategoryDTO, type StatusDTO } from "../dto";
import { progressTone } from "../progress-tone";
import { AddCategoriesDialog, CategorySheet, MoveDialog, SuggestDialog, type CategoryOption, type MoveEntry } from "./dialogs";

export type { CategoryOption } from "./dialogs";

function periodLabel(start: string, end: string): string {
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${fmt(start)} to ${fmt(end)}`;
}

/** Inline editable amount. Saves on blur when changed. Masks while privacy mode is on and the field is idle. */
function AllocInput({ status, cat }: { status: StatusDTO; cat: CategoryDTO }) {
  const initial = fromMinor(cat.allocated, status.decimals);
  const [draft, setDraft] = useState(initial);
  const [focused, setFocused] = useState(false);
  const [pending, start] = useTransition();
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = (!hydrated || hidden) && !focused;

  useEffect(() => setDraft(initial), [initial]);

  function commit() {
    setFocused(false);
    if (draft.trim() === initial) return;
    start(async () => {
      const res = await setAllocationAction({ budgetId: status.id, categoryId: cat.categoryId, periodStart: status.period.start, amount: draft });
      if (res.error) {
        toast.error(res.error);
        setDraft(initial);
      }
    });
  }

  return (
    <Input
      aria-label={`Allocated for ${cat.name}`}
      type={masked ? "password" : "text"}
      inputMode="decimal"
      value={masked ? "0000" : draft}
      readOnly={masked}
      disabled={pending}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className="h-8 text-right tabular-nums md:max-w-32"
    />
  );
}

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-center justify-between gap-2 md:justify-end", className)}>
      <span className="text-xs text-muted-foreground md:hidden">{label}</span>
      <span className="text-sm">{children}</span>
    </div>
  );
}

const GRID_FULL = "md:grid-cols-[minmax(0,1.6fr)_8rem_repeat(4,minmax(0,1fr))_auto]";
const GRID_TRACK = "md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]";

export function BudgetView({
  initialMoves,
  status,
  options,
  prev,
  next,
  canRecalculate,
}: {
  initialMoves: MoveEntry[];
  status: StatusDTO;
  options: CategoryOption[];
  prev: string | null;
  next: string | null;
  canRecalculate: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [moves, setMoves] = useState<MoveEntry[]>(initialMoves);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveKey, setMoveKey] = useState(0);
  const [moveFrom, setMoveFrom] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [configId, setConfigId] = useState<string | null>(null);

  const tracking = status.method === "tracking";
  const envelope = status.method === "envelope";
  const money = (m: string, className?: string, signed = false) => <Money minor={m} currency={status.currency} decimals={status.decimals} className={className} signed={signed} />;

  // Celebrate once when Unassigned lands on exactly zero (not on first paint, not on period switch).
  const seen = useRef<{ start: string; u: string | null } | null>(null);
  useEffect(() => {
    const u = status.unassigned;
    const p = seen.current;
    if (p && p.start === status.period.start && p.u !== null && p.u !== "0" && u === "0") celebrate("coin");
    seen.current = { start: status.period.start, u };
  }, [status.unassigned, status.period.start]);

  const unassigned = status.unassigned;
  const unassignedZero = unassigned === "0" && BigInt(status.income ?? "0") > 0n;
  const unassignedNeg = unassigned !== null && BigInt(unassigned) < 0n;

  function openMove(from: string | null) {
    setMoveFrom(from);
    setMoveKey((k) => k + 1);
    setMoveOpen(true);
  }

  function undo(m: MoveEntry) {
    start(async () => {
      const res = await reverseMoveAction({ budgetId: status.id, moveId: m.id });
      if (res.error) {
        toast.error(res.error);
        return;
      }
      setMoves((list) => list.filter((x) => x.id !== m.id));
    });
  }

  function recalc() {
    start(async () => {
      const res = await recalculateAction({ budgetId: status.id, periodStart: status.period.start });
      if (res.error) toast.error(res.error);
      else toast.success("Recalculated.");
    });
  }

  const hrefFor = (d: string) => `/budgets/${status.id}?p=${d}`;
  const configCat = status.categories.find((c) => c.categoryId === configId) ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={status.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{METHOD_LABEL[status.method]}</Badge>
            <span>{PERIOD_LABEL[status.periodType as keyof typeof PERIOD_LABEL] ?? status.periodType}</span>
            <span>{status.currency}</span>
          </span>
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
              <PlusIcon /> Add categories
            </Button>
            {tracking ? null : (
              <Button variant="outline" size="sm" onClick={() => setSuggestOpen(true)} disabled={status.categories.length === 0}>
                <SparklesIcon /> Suggest allocations
              </Button>
            )}
            {canRecalculate ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More actions">
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={recalc} disabled={pending}>
                    Recalculate
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="icon" aria-label="Previous period" asChild={prev !== null} disabled={prev === null}>
          {prev !== null ? (
            <Link href={hrefFor(prev)} scroll={false}>
              <ChevronLeftIcon />
            </Link>
          ) : (
            <ChevronLeftIcon />
          )}
        </Button>
        <div className="text-center text-sm font-medium">{periodLabel(status.period.start, status.period.end)}</div>
        <Button variant="outline" size="icon" aria-label="Next period" asChild={next !== null} disabled={next === null}>
          {next !== null ? (
            <Link href={hrefFor(next)} scroll={false}>
              <ChevronRightIcon />
            </Link>
          ) : (
            <ChevronRightIcon />
          )}
        </Button>
      </div>

      {envelope && unassigned !== null ? (
        <div
          className={cn(
            "sticky top-14 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-3 shadow-sm",
            unassignedNeg && "border-destructive/50",
          )}
        >
          <div>
            <div className="text-xs text-muted-foreground">Unassigned</div>
            <div className={cn("text-xl font-semibold", unassignedNeg && "text-destructive")}>{money(unassigned, undefined, true)}</div>
          </div>
          <div className="text-sm text-muted-foreground">
            {unassignedZero ? "Every dollar has a job. Even the lazy ones." : unassignedNeg ? "Over-assigned. Move some back." : <>Income this period: {money(status.income ?? "0")}</>}
          </div>
        </div>
      ) : null}

      {status.categories.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              anim="sad-piggy"
              title="Nothing to budget yet"
              body="Add some categories and this page gets opinions."
              action={
                <Button onClick={() => setAddOpen(true)}>
                  <PlusIcon /> Add categories
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          <div className={cn("hidden gap-3 px-4 text-xs text-muted-foreground md:grid", tracking ? GRID_TRACK : GRID_FULL)}>
            <div>Category</div>
            {tracking ? (
              <div className="text-right">Spent</div>
            ) : (
              <>
                <div className="text-right">Allocated</div>
                <div className="text-right">Carried in</div>
                <div className="text-right">Moves</div>
                <div className="text-right">Spent</div>
                <div className="text-right">Available</div>
              </>
            )}
            <div className="w-16" />
          </div>
          {status.categories.map((c) => {
            const net = (BigInt(c.movesIn) - BigInt(c.movesOut)).toString();
            const over = BigInt(c.available) < 0n;
            return (
              <div key={c.categoryId} className={cn("grid gap-2 rounded-lg border bg-card px-4 py-3 md:items-center md:gap-3", tracking ? GRID_TRACK : GRID_FULL)}>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{c.name}</div>
                  {c.sinking ? (
                    <div className="text-xs text-muted-foreground">
                      Sinking fund, target {money(c.sinking.target)} by {c.sinking.targetDate}
                    </div>
                  ) : null}
                </div>
                {tracking ? (
                  <Cell label="Spent">{money(c.spent)}</Cell>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2 md:justify-end">
                      <span className="text-xs text-muted-foreground md:hidden">Allocated</span>
                      <AllocInput status={status} cat={c} />
                    </div>
                    <Cell label="Carried in">{money(c.carriedIn)}</Cell>
                    <Cell label="Moves">{money(net, undefined, true)}</Cell>
                    <Cell label="Spent">{money(c.spent)}</Cell>
                    <Cell label="Available">{money(c.available, cn("font-medium", over && "text-destructive"))}</Cell>
                  </>
                )}
                <div className="flex items-center justify-end gap-1">
                  {tracking ? null : (
                    <Button variant="ghost" size="icon" className="size-8" aria-label={`Move money from ${c.name}`} onClick={() => openMove(c.categoryId)}>
                      <ArrowLeftRightIcon />
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="size-8" aria-label={`Settings for ${c.name}`} onClick={() => setConfigId(c.categoryId)}>
                    <SettingsIcon />
                  </Button>
                </div>
                {tracking ? null : <Progress value={c.pct} className={cn("md:col-span-full", progressTone(c.pct))} aria-label={`${c.name} progress`} />}
              </div>
            );
          })}
        </div>
      )}

      {tracking || status.categories.length === 0 ? null : (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Moves</h2>
            <Button variant="outline" size="sm" onClick={() => openMove(null)}>
              <ArrowLeftRightIcon /> Move money
            </Button>
          </div>
          {moves.length === 0 ? (
            <p className="text-sm text-muted-foreground">No moves this period. Moves you make here can be undone.</p>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {moves.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate">
                      {m.from} to {m.to}: {money(m.amount)}
                    </div>
                    {m.reason ? <div className="truncate text-xs text-muted-foreground">{m.reason}</div> : null}
                  </div>
                  <Button variant="ghost" size="sm" disabled={pending} onClick={() => undo(m)}>
                    <Undo2Icon /> Undo
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <MoveDialog
        key={moveKey}
        open={moveOpen}
        onOpenChange={setMoveOpen}
        status={status}
        initialFrom={moveFrom}
        onMoved={(m) => setMoves((list) => [m, ...list])}
      />
      <AddCategoriesDialog
        open={addOpen}
        onOpenChange={(o) => {
          setAddOpen(o);
          if (!o) router.refresh();
        }}
        budgetId={status.id}
        options={options}
        existing={new Set(status.categories.map((c) => c.categoryId))}
      />
      <SuggestDialog key={status.period.start} open={suggestOpen} onOpenChange={setSuggestOpen} status={status} />
      <CategorySheet cat={configCat} status={status} onClose={() => setConfigId(null)} />
    </div>
  );
}
