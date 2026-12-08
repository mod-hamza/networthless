import { isoDecimals } from "@/app/(app)/accounts/shared";
import { fromMinor, toMinor } from "@/lib/money";

export { isoDecimals };

export const FREQUENCY_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
] as const;

export const FREQUENCY_LABEL: Record<string, string> = Object.fromEntries(FREQUENCY_OPTIONS.map((f) => [f.value, f.label]));

export const NONE = "__none__";

export type SourceForm = {
  name: string;
  expectedAmount: string;
  currency: string;
  accountId: string;
  frequency: (typeof FREQUENCY_OPTIONS)[number]["value"];
  intervalCount: string;
  dayOfMonth: string;
  isVariable: boolean;
  active: boolean;
};

export function emptySourceForm(baseCurrency: string): SourceForm {
  return {
    name: "",
    expectedAmount: "",
    currency: baseCurrency,
    accountId: "",
    frequency: "monthly",
    intervalCount: "1",
    dayOfMonth: "",
    isVariable: false,
    active: true,
  };
}

/** Builds the createIncomeSource / updateIncomeSource input. Throws Error with a plain message. */
export function buildSourceInput(f: SourceForm) {
  const name = f.name.trim();
  if (!name) throw new Error("Give the income source a name");
  const currency = f.currency.trim().toUpperCase();
  if (currency.length !== 3) throw new Error("Currency must be a 3-letter code");
  const interval = Number(f.intervalCount || "1");
  if (!Number.isInteger(interval) || interval < 1) throw new Error("Every N must be a whole number, 1 or more");
  const day = f.dayOfMonth.trim();
  const dayOfMonth = day === "" ? null : Number(day);
  if (dayOfMonth !== null && (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)) {
    throw new Error("Day of month must be 1 to 31");
  }
  const amount = f.expectedAmount.trim();
  return {
    name,
    expectedAmount: amount === "" ? null : toMinor(amount, isoDecimals(currency)).toString(),
    currency,
    accountId: f.accountId || null,
    frequency: f.frequency,
    intervalCount: interval,
    dayOfMonth,
    isVariable: f.isVariable,
    active: f.active,
  };
}

export type TargetForm = {
  key: string;
  kind: "budget_category" | "account";
  targetId: string;
  mode: "fixed" | "percent";
  value: string;
};

export type AllocationForm = {
  name: string;
  incomeSourceId: string;
  mode: "confirm" | "auto";
  enabled: boolean;
  targets: TargetForm[];
};

let seq = 0;
export const nextTargetKey = () => `t${++seq}`;

export function emptyTarget(): TargetForm {
  return { key: nextTargetKey(), kind: "budget_category", targetId: "", mode: "fixed", value: "" };
}

export function emptyAllocationForm(sourceId: string): AllocationForm {
  return { name: "", incomeSourceId: sourceId, mode: "confirm", enabled: true, targets: [emptyTarget()] };
}

/** Builds targets in the shape the allocation_rule service expects. Fixed amounts use the source currency. */
export function buildAllocationInput(f: AllocationForm, currency: string) {
  const name = f.name.trim();
  if (!name) throw new Error("Give the allocation rule a name");
  if (!f.incomeSourceId) throw new Error("Pick an income source");
  if (f.targets.length === 0) throw new Error("Add at least one target");
  const decimals = isoDecimals(currency);
  const targets = f.targets.map((t) => {
    if (!t.targetId) throw new Error("Pick a target for every row");
    const v = t.value.trim();
    if (!v) throw new Error("Enter an amount or percent for every row");
    if (t.mode === "fixed") {
      const fixedAmount = toMinor(v, decimals);
      if (fixedAmount <= 0n) throw new Error("Fixed amounts must be above zero");
      return { kind: t.kind, targetId: t.targetId, fixedAmount: fixedAmount.toString() };
    }
    return { kind: t.kind, targetId: t.targetId, percent: v };
  });
  return { incomeSourceId: f.incomeSourceId, name, mode: f.mode, enabled: f.enabled, targets };
}

/** Plain-text summary of a stored target, for lists. */
export function targetSummary(t: { fixedAmount?: string; percent?: string }, decimals: number): string {
  if (t.fixedAmount !== undefined) return `fixed ${fromMinor(t.fixedAmount, decimals)}`;
  return `${t.percent}%`;
}

/** Variance comes in as minor-unit string. */
export function varianceTone(variance: string): string {
  const v = BigInt(variance);
  if (v > 0n) return "text-emerald-600 dark:text-emerald-400";
  if (v < 0n) return "text-destructive";
  return "text-muted-foreground";
}
