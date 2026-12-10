"use client";

import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { convertSuggestionAction, setSubscriptionStatusAction } from "./actions";
import { formatDay } from "./format";
import type { SubscriptionDTO, SuggestionDTO } from "./types";

const STATUS_LABEL: Record<SubscriptionDTO["status"], string> = { active: "Active", paused: "Paused", cancelled: "Cancelled" };

/** Latest charge differs from the one before it. */
function priceChange(s: SubscriptionDTO) {
  const n = s.prices.length;
  if (n < 2) return null;
  const last = s.prices[n - 1];
  const prev = s.prices[n - 2];
  if (last.amount === prev.amount) return null;
  return { from: prev, to: last };
}

export function SubscriptionsTab({
  subscriptions,
  totals,
  suggestions,
}: {
  subscriptions: SubscriptionDTO[];
  totals: Record<string, { monthly: string; yearly: string }>;
  suggestions: SuggestionDTO[];
}) {
  const currencies = Object.keys(totals).sort();

  return (
    <div className="space-y-6">
      {currencies.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {currencies.map((c) => (
            <div key={c} className="contents">
              <StatCard label={`Monthly burn (${c})`} className="h-full">
                <Money minor={totals[c].monthly} currency={c} decimals={isoDecimals(c)} className="text-2xl font-semibold" />
              </StatCard>
              <StatCard label={`Yearly burn (${c})`} className="h-full">
                <Money minor={totals[c].yearly} currency={c} decimals={isoDecimals(c)} className="text-2xl font-semibold" />
              </StatCard>
            </div>
          ))}
        </div>
      ) : null}

      {subscriptions.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              anim="empty-wallet"
              title="No subscriptions. Rare. Admirable. Suspicious."
              body="Convert a detected charge below, or wait for the detector to find one."
            />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="divide-y p-0">
            {subscriptions.map((s) => {
              const change = priceChange(s);
              const decimals = isoDecimals(s.currency);
              return (
                <div key={s.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{s.name}</span>
                      {change ? (
                        <Badge variant="destructive" title={`Was ${change.from.amount} ${change.from.currency}`}>
                          Price changed {formatDay(change.to.effectiveDate)}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Next charge {s.nextChargeDate && s.status === "active" ? formatDay(s.nextChargeDate) : "not scheduled"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 lg:justify-end">
                    <div className="text-right">
                      <Money minor={s.monthly} currency={s.currency} decimals={decimals} className="block font-medium" />
                      <span className="text-xs text-muted-foreground">
                        per month · <Money minor={s.yearly} currency={s.currency} decimals={decimals} /> per year
                      </span>
                    </div>
                    <Select
                      value={s.status}
                      onValueChange={async (v) => {
                        const r = await setSubscriptionStatusAction(s.id, v as SubscriptionDTO["status"]);
                        if ("error" in r) toast.error(r.error);
                      }}
                    >
                      <SelectTrigger className="w-32" aria-label={`Status of ${s.name}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(STATUS_LABEL) as SubscriptionDTO["status"][]).map((v) => (
                          <SelectItem key={v} value={v}>
                            {STATUS_LABEL[v]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <PriceHistory sub={s} />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {suggestions.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">Detected</h2>
          <p className="text-xs text-muted-foreground">Repeating charges with the same payee and similar amounts.</p>
          <Card>
            <CardContent className="divide-y p-0">
              {suggestions.map((g) => (
                <div key={g.payeeId} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-medium">{g.payeeName}</p>
                    <p className="text-xs text-muted-foreground">
                      {g.charges} charges, {g.frequency}. Next about {formatDay(g.nextChargeDate)}.
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-3 sm:justify-end">
                    <Money minor={g.amount} currency={g.currency} decimals={isoDecimals(g.currency)} className="font-medium" />
                    <Button
                      size="sm"
                      onClick={async () => {
                        const r = await convertSuggestionAction(g.payeeId);
                        if ("error" in r) toast.error(r.error);
                        else toast.success(`${g.payeeName} is now a subscription.`);
                      }}
                    >
                      Convert
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      ) : null}
    </div>
  );
}

function PriceHistory({ sub }: { sub: SubscriptionDTO }) {
  const decimals = isoDecimals(sub.currency);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost">
          History
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <p className="mb-2 text-sm font-medium">Price history</p>
        {sub.prices.length === 0 ? (
          <p className="text-xs text-muted-foreground">No prices recorded yet.</p>
        ) : (
          <ul className="space-y-1.5 text-sm">
            {[...sub.prices].reverse().map((p) => (
              <li key={p.effectiveDate} className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">From {formatDay(p.effectiveDate)}</span>
                <Money minor={p.amount} currency={p.currency} decimals={decimals} />
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
