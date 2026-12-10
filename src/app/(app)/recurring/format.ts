import type { BillView, Freq, Rule, TemplateForm } from "./types";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const UNIT: Record<Freq, string> = { daily: "day", weekly: "week", monthly: "month", yearly: "year" };

export const BILL_LABEL: Record<BillView, string> = {
  upcoming: "Upcoming",
  due: "Due",
  overdue: "Overdue",
  paid: "Paid",
  skipped: "Skipped",
};

export const BILL_VARIANT: Record<BillView, "secondary" | "default" | "destructive" | "outline"> = {
  upcoming: "secondary",
  due: "default",
  overdue: "destructive",
  paid: "outline",
  skipped: "outline",
};

/** Whole days from b to a (a minus b), calendar dates only. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

export function formatDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

export function relativeDay(n: number): string {
  if (n < 0) return `${-n} ${-n === 1 ? "day" : "days"} overdue`;
  if (n === 0) return "Due today";
  if (n === 1) return "Tomorrow";
  return `In ${n} days`;
}

function dayPart(day: number): string {
  return day === -1 ? "the last day" : `day ${day}`;
}

/** Human readable schedule, e.g. "Every 2 weeks on Monday, until 1 Mar 2027". */
export function scheduleText(rule: Rule): string {
  const unit = UNIT[rule.freq];
  const every = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
  let on = "";
  if (rule.freq === "weekly" && rule.byWeekday?.length) on = ` on ${WEEKDAYS[rule.byWeekday[0]]}`;
  if (rule.freq === "monthly" && rule.byMonthDay != null) on = ` on ${dayPart(rule.byMonthDay)}`;
  if (rule.freq === "yearly") {
    const month = MONTHS[Number(rule.start.slice(5, 7)) - 1];
    const day = rule.byMonthDay ?? Number(rule.start.slice(8, 10));
    on = day === -1 ? ` on the last day of ${month}` : ` on ${month} ${day}`;
  }
  let end = "";
  if (rule.until) end = `, until ${formatDay(rule.until)}`;
  if (rule.count) end = `, ${rule.count} times`;
  return `${every}${on}${end}`;
}

/** Builds the service rule from the template form. Day fields only apply to their frequency. */
export function ruleFrom(
  f: Pick<TemplateForm, "freq" | "interval" | "weekday" | "monthDay" | "start" | "endMode" | "until" | "count">,
): Rule {
  const dayBased = f.freq === "monthly" || f.freq === "yearly";
  return {
    freq: f.freq,
    interval: Math.max(1, Math.trunc(f.interval) || 1),
    byWeekday: f.freq === "weekly" && f.weekday != null ? [f.weekday] : undefined,
    byMonthDay: dayBased && f.monthDay != null ? f.monthDay : undefined,
    start: f.start,
    until: f.endMode === "date" && f.until ? f.until : undefined,
    count: f.endMode === "count" ? f.count : undefined,
  };
}

/** Decimal string without sign, for amount inputs. Minor units are never parsed on the client. */
export function absDecimal(minor: string, decimals: number): string {
  const neg = minor.startsWith("-");
  const digits = neg ? minor.slice(1) : minor;
  if (decimals === 0) return digits;
  const padded = digits.padStart(decimals + 1, "0");
  return `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}
