import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, numeric, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";
import { account } from "./accounts";
import { transaction } from "./transactions";

export const GOAL_STATUSES = ["active", "achieved", "archived"] as const;

export const goal = pgTable(
  "goal",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    targetAmount: minor("target_amount").notNull(),
    currency: text("currency").notNull(),
    deadline: date("deadline", { mode: "string" }),
    /** When set, progress = linked account balance; otherwise manual contributions. */
    accountId: uuid("account_id").references(() => account.id),
    status: text("status", { enum: GOAL_STATUSES }).notNull().default("active"),
    /** Highest milestone already notified: 0, 25, 50, 75, 100. */
    lastMilestoneNotified: integer("last_milestone_notified").notNull().default(0),
    color: text("color"),
    icon: text("icon"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("goal_household_status_idx").on(t.householdId, t.status)],
);

export const goalContribution = pgTable(
  "goal_contribution",
  {
    id: id(),
    householdId: householdId(),
    goalId: uuid("goal_id")
      .notNull()
      .references(() => goal.id),
    date: date("date", { mode: "string" }).notNull(),
    /** Signed minor units in the goal currency. */
    amount: minor("amount").notNull(),
    transactionId: uuid("transaction_id").references(() => transaction.id),
    note: text("note"),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("goal_contribution_goal_idx").on(t.goalId, t.date), index("goal_contribution_household_idx").on(t.householdId)],
);

export const holding = pgTable(
  "holding",
  {
    id: id(),
    householdId: householdId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    assetName: text("asset_name").notNull(),
    symbol: text("symbol"),
    /** Decimal string; crypto up to 8 places and beyond. */
    quantity: numeric("quantity", { precision: 38, scale: 12 }).notNull().default("0"),
    /** Currency prices are quoted in. */
    currency: text("currency").notNull(),
    /** Price precision (decimals) for this asset, up to 8. */
    precision: integer("precision").notNull().default(2),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("holding_household_account_idx").on(t.householdId, t.accountId)],
);

export const pricePoint = pgTable(
  "price_point",
  {
    id: id(),
    householdId: householdId(),
    holdingId: uuid("holding_id")
      .notNull()
      .references(() => holding.id),
    date: date("date", { mode: "string" }).notNull(),
    /** Price per unit as decimal string (not bigint: sub-minor precision). */
    price: numeric("price", { precision: 38, scale: 12 }).notNull(),
    currency: text("currency").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("price_point_holding_date_uq").on(t.holdingId, t.date), index("price_point_household_idx").on(t.householdId)],
);

/** Dated manual value history for `asset` accounts. */
export const assetValue = pgTable(
  "asset_value",
  {
    id: id(),
    householdId: householdId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    date: date("date", { mode: "string" }).notNull(),
    value: minor("value").notNull(),
    currency: text("currency").notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("asset_value_account_date_uq").on(t.accountId, t.date), index("asset_value_household_idx").on(t.householdId)],
);

export const scenario = pgTable(
  "scenario",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    description: text("description"),
    horizonMonths: integer("horizon_months").notNull().default(12),
    /** Array of typed adjustments applied over the baseline forecast. */
    adjustments: jsonb("adjustments").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("scenario_household_idx").on(t.householdId)],
);

export const DEBT_STRATEGIES = ["snowball", "avalanche", "custom"] as const;

export const debtPlan = pgTable(
  "debt_plan",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    strategy: text("strategy", { enum: DEBT_STRATEGIES }).notNull().default("avalanche"),
    extraAmount: minor("extra_amount").notNull().default(sql`0`),
    currency: text("currency").notNull(),
    /** Included debt account ids, in custom order when strategy = custom. */
    accountIds: jsonb("account_ids").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("debt_plan_household_idx").on(t.householdId)],
);

/** Daily balance per account for net worth history; rebuilt on backdated edits. */
export const accountBalanceSnapshot = pgTable(
  "account_balance_snapshot",
  {
    id: id(),
    householdId: householdId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    date: date("date", { mode: "string" }).notNull(),
    balance: minor("balance").notNull(),
    currency: text("currency").notNull(),
    balanceBase: minor("balance_base").notNull(),
    fxRate: numeric("fx_rate", { precision: 28, scale: 12 }).notNull().default("1"),
    includeInNetWorth: boolean("include_in_net_worth").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("account_balance_snapshot_account_date_uq").on(t.accountId, t.date),
    index("account_balance_snapshot_household_date_idx").on(t.householdId, t.date),
  ],
);
