import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";
import { category } from "./categorization";

export const BUDGET_METHODS = ["tracking", "limits", "envelope"] as const;
export type BudgetMethod = (typeof BUDGET_METHODS)[number];
export const BUDGET_PERIOD_TYPES = ["monthly", "custom_day", "weekly", "biweekly", "custom_range"] as const;
export type BudgetPeriodType = (typeof BUDGET_PERIOD_TYPES)[number];
export const ROLLOVER_MODES = ["reset", "carry_surplus", "carry_both"] as const;
export type RolloverMode = (typeof ROLLOVER_MODES)[number];

export const budget = pgTable(
  "budget",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    method: text("method", { enum: BUDGET_METHODS }).notNull().default("limits"),
    periodType: text("period_type", { enum: BUDGET_PERIOD_TYPES }).notNull().default("monthly"),
    /** custom_day: day of month (1-31). weekly/biweekly: anchor date. custom_range: start date. */
    periodAnchor: date("period_anchor", { mode: "string" }),
    periodAnchorDay: integer("period_anchor_day"),
    /** custom_range only. */
    rangeEnd: date("range_end", { mode: "string" }),
    currency: text("currency").notNull(),
    /** Alert thresholds in percent, e.g. [80, 100]. */
    alertThresholds: jsonb("alert_thresholds").$type<number[]>().notNull().default([80, 100]),
    isDefault: boolean("is_default").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("budget_household_idx").on(t.householdId, t.archived)],
);

export const budgetCategory = pgTable(
  "budget_category",
  {
    id: id(),
    householdId: householdId(),
    budgetId: uuid("budget_id")
      .notNull()
      .references(() => budget.id),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => category.id),
    rolloverMode: text("rollover_mode", { enum: ROLLOVER_MODES }).notNull().default("reset"),
    isSinking: boolean("is_sinking").notNull().default(false),
    sinkingTargetAmount: minor("sinking_target_amount"),
    sinkingTargetDate: date("sinking_target_date", { mode: "string" }),
    autoAllocate: boolean("auto_allocate").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex("budget_category_budget_category_uq").on(t.budgetId, t.categoryId),
    index("budget_category_household_idx").on(t.householdId),
  ],
);

/** Allocated amount for one budget_category in one period (period_start = first day of period). */
export const budgetAllocation = pgTable(
  "budget_allocation",
  {
    id: id(),
    householdId: householdId(),
    budgetCategoryId: uuid("budget_category_id")
      .notNull()
      .references(() => budgetCategory.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("budget_allocation_category_period_uq").on(t.budgetCategoryId, t.periodStart),
    index("budget_allocation_household_period_idx").on(t.householdId, t.periodStart),
  ],
);

/** Move between envelopes. from null = Unassigned pool, to null = back to Unassigned. */
export const budgetMove = pgTable(
  "budget_move",
  {
    id: id(),
    householdId: householdId(),
    budgetId: uuid("budget_id")
      .notNull()
      .references(() => budget.id),
    fromBudgetCategoryId: uuid("from_budget_category_id").references(() => budgetCategory.id),
    toBudgetCategoryId: uuid("to_budget_category_id").references(() => budgetCategory.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    reason: text("reason"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("budget_move_household_period_idx").on(t.householdId, t.budgetId, t.periodStart),
    index("budget_move_from_idx").on(t.fromBudgetCategoryId),
    index("budget_move_to_idx").on(t.toBudgetCategoryId),
  ],
);

/** Cached per-category available/rolled amounts. Recomputable; invalidate on upstream change. */
export const budgetPeriodSnapshot = pgTable(
  "budget_period_snapshot",
  {
    id: id(),
    householdId: householdId(),
    budgetCategoryId: uuid("budget_category_id")
      .notNull()
      .references(() => budgetCategory.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    allocated: minor("allocated").notNull().default(sql`0`),
    carriedIn: minor("carried_in").notNull().default(sql`0`),
    movesIn: minor("moves_in").notNull().default(sql`0`),
    movesOut: minor("moves_out").notNull().default(sql`0`),
    spent: minor("spent").notNull().default(sql`0`),
    available: minor("available").notNull().default(sql`0`),
    stale: boolean("stale").notNull().default(false),
    computedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("budget_period_snapshot_category_period_uq").on(t.budgetCategoryId, t.periodStart),
    index("budget_period_snapshot_household_period_idx").on(t.householdId, t.periodStart),
  ],
);
