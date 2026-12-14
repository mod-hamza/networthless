import { addDays } from "@/lib/engine";
import { periodDates, todayInTz, type WeekStart } from "@/lib/dates";
import { format } from "@/lib/money";
import type { Context } from "../context";
import { listBills } from "./bills";
import { listGoals } from "./goals";
import { getHousehold } from "./household";
import { runReport, spendingByCategory } from "./reports";

export type SummaryKind = "weekly" | "monthly";

export type Summary = {
  kind: SummaryKind;
  /** Event type used when the summary is emitted as a notification. */
  event: "weekly_insights" | "scheduled_report";
  title: string;
  body: string;
  /** App path the notification links to. */
  url: string;
  period: { from: string; to: string };
  /** Stable per period, so a re-run on the same day does not notify twice. */
  dedupeKey: string;
};

/**
 * Compose the weekly (last full week) or monthly (last full month) summary from aggregates:
 * spend vs the previous period, top categories, bills due soon, goal progress.
 */
export async function composeSummary(ctx: Context, kind: SummaryKind, now: Date = new Date()): Promise<Summary> {
  const hh = await getHousehold(ctx, {});
  const fdw = hh.firstDayOfWeek as WeekStart;
  const cur = { code: hh.baseCurrency, decimals: hh.baseCurrencyDecimals };
  const money = (minor: string | bigint) => format(minor, cur);
  const unit = kind === "weekly" ? "week" : "month";
  const period = periodDates(unit, hh.timezone, { now, firstDayOfWeek: fdw, offset: -1 });
  const today = todayInTz(hh.timezone, now);

  const [spend, cats] = await Promise.all([
    runReport(ctx, { dateFrom: period.from, dateTo: period.to, measures: ["sum"], comparison: "previous_period" }),
    spendingByCategory(ctx, { dateFrom: period.from, dateTo: period.to }),
  ]);
  const total = BigInt(spend.totals.sum ?? "0");
  const prev = BigInt(spend.previousTotals?.sum ?? "0");
  let vs: string;
  if (prev === 0n) vs = total === 0n ? "nothing spent either period" : "no spending in the period before";
  else {
    const pct = Number(((total - prev) * 1000n) / prev) / 10;
    vs = `${pct >= 0 ? "up" : "down"} ${Math.abs(pct).toFixed(1)}% from ${money(prev)}`;
  }
  const top = cats.items.slice(0, 3).map((c) => `${c.name} ${money(c.amountMinor)}`);

  const horizon = addDays(today, kind === "weekly" ? 7 : 30);
  const bills = (await listBills(ctx, {})).filter((b) => b.dueDate <= horizon && (b.view === "upcoming" || b.view === "due" || b.view === "overdue"));

  const goals = await listGoals(ctx, { today });
  const lines = [`Spent ${money(total)} (${vs}).`];
  lines.push(top.length ? `Top categories: ${top.join(", ")}.` : "No categorized spending.");
  lines.push(`${bills.length} bill${bills.length === 1 ? "" : "s"} due in the next ${kind === "weekly" ? "7" : "30"} days.`);
  if (goals.length) {
    const active = goals.filter((g) => g.status === "active");
    const avg = active.length ? Math.round(active.reduce((s, g) => s + g.progressBps, 0) / active.length / 100) : null;
    lines.push(`Goals: ${goals.filter((g) => g.status === "achieved").length} reached, ${active.length} active${avg === null ? "" : `, ${avg}% average progress`}.`);
  }

  const label = kind === "weekly" ? `${period.from} to ${period.to}` : period.from.slice(0, 7);
  return {
    kind,
    event: kind === "weekly" ? "weekly_insights" : "scheduled_report",
    title: kind === "weekly" ? `Your week: ${label}` : `Monthly report: ${label}`,
    body: lines.join("\n"),
    url: kind === "weekly" ? "/reports" : `/reports?month=${period.from.slice(0, 7)}`,
    period,
    dedupeKey: `${kind}:${period.from}`,
  };
}
