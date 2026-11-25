import { CURRENCIES } from "@/db/currencies";
import type { BudgetStatus } from "@/server/services/budgets";

/** Decimals for a currency code; 2 when unknown. */
export function decimalsOf(code: string): number {
  return CURRENCIES.find((c) => c.code === code)?.decimals ?? 2;
}

export type SinkingDTO = { target: string; targetDate: string; saved: string; periodsRemaining: number; suggested: string };

export type CategoryDTO = {
  categoryId: string;
  name: string;
  rolloverMode: "reset" | "carry_surplus" | "carry_both";
  allocated: string;
  carriedIn: string;
  movesIn: string;
  movesOut: string;
  spent: string;
  available: string;
  pct: number;
  sinking: SinkingDTO | null;
};

export type StatusDTO = {
  id: string;
  name: string;
  method: "tracking" | "limits" | "envelope";
  periodType: string;
  currency: string;
  decimals: number;
  period: { start: string; end: string };
  categories: CategoryDTO[];
  overall: { allocated: string; spent: string; available: string; pct: number };
  income: string | null;
  unassigned: string | null;
};

/** bigint to string so the status can cross the server/client boundary. */
export function toStatusDTO(s: BudgetStatus): StatusDTO {
  return {
    id: s.budget.id,
    name: s.budget.name,
    method: s.budget.method,
    periodType: s.budget.periodType,
    currency: s.budget.currency,
    decimals: decimalsOf(s.budget.currency),
    period: s.period,
    categories: s.categories.map((c) => ({
      categoryId: c.categoryId,
      name: c.name,
      rolloverMode: c.rolloverMode,
      allocated: c.allocated.toString(),
      carriedIn: c.carriedIn.toString(),
      movesIn: c.movesIn.toString(),
      movesOut: c.movesOut.toString(),
      spent: c.spent.toString(),
      available: c.available.toString(),
      pct: c.pct,
      sinking: c.sinking
        ? {
            target: c.sinking.target.toString(),
            targetDate: c.sinking.targetDate,
            saved: c.sinking.saved.toString(),
            periodsRemaining: c.sinking.periodsRemaining,
            suggested: c.sinking.suggested.toString(),
          }
        : null,
    })),
    overall: { allocated: s.overall.allocated.toString(), spent: s.overall.spent.toString(), available: s.overall.available.toString(), pct: s.overall.pct },
    income: s.income?.toString() ?? null,
    unassigned: s.unassigned?.toString() ?? null,
  };
}

export const METHOD_LABEL = { tracking: "Tracking", limits: "Limits", envelope: "Envelope" } as const;
export const METHOD_HELP = {
  tracking: "Tracking: no limits, just a record of what you spent. Judgment-free, mostly.",
  limits: "Limits: a cap per category per period. Go over and the bar turns red.",
  envelope: "Envelope: assign every unit of income to a category until Unassigned hits zero.",
} as const;
export const PERIOD_LABEL = {
  monthly: "Monthly",
  custom_day: "Monthly from a set day",
  weekly: "Weekly",
  biweekly: "Every two weeks",
  custom_range: "One-off date range",
} as const;
export const ROLLOVER_HELP = {
  reset: "Reset: available restarts from the new allocation each period.",
  carry_surplus: "Carry surplus: unspent carries forward. Overspending does not.",
  carry_both: "Carry both: unspent and overspend both carry forward.",
} as const;
