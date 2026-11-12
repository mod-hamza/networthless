import { boolean, index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";
import { account } from "./accounts";
import { recurringTemplate, FREQUENCIES } from "./recurring";

export const incomeSource = pgTable(
  "income_source",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    expectedAmount: minor("expected_amount"),
    currency: text("currency").notNull(),
    accountId: uuid("account_id").references(() => account.id),
    frequency: text("frequency", { enum: FREQUENCIES }).notNull().default("monthly"),
    intervalCount: integer("interval_count").notNull().default(1),
    dayOfMonth: integer("day_of_month"),
    /** Variable income: forecasts use trailing average. */
    isVariable: boolean("is_variable").notNull().default(false),
    recurringTemplateId: uuid("recurring_template_id").references(() => recurringTemplate.id),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("income_source_household_idx").on(t.householdId, t.active)],
);

export const ALLOCATION_MODES = ["confirm", "auto"] as const;
export const ALLOCATION_TARGET_KINDS = ["budget_category", "goal", "account"] as const;

export const allocationRule = pgTable(
  "allocation_rule",
  {
    id: id(),
    householdId: householdId(),
    incomeSourceId: uuid("income_source_id")
      .notNull()
      .references(() => incomeSource.id),
    name: text("name").notNull(),
    mode: text("mode", { enum: ALLOCATION_MODES }).notNull().default("confirm"),
    enabled: boolean("enabled").notNull().default(true),
    /**
     * Ordered targets: {kind: budget_category|goal|account, targetId, fixedAmount?: string (minor), percent?: string}.
     * Remainder goes to Unassigned.
     */
    targets: jsonb("targets").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("allocation_rule_household_source_idx").on(t.householdId, t.incomeSourceId)],
);
