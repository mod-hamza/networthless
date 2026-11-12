import { boolean, date, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";
import { account } from "./accounts";
import { category, payee } from "./categorization";
import { transaction } from "./transactions";

export const RECURRING_TYPES = ["income", "expense", "transfer"] as const;
export const FREQUENCIES = ["daily", "weekly", "monthly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const AMOUNT_MODELS = ["fixed", "variable"] as const;
export const POSTING_MODES = ["auto_post", "confirm"] as const;

export const recurringTemplate = pgTable(
  "recurring_template",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    type: text("type", { enum: RECURRING_TYPES }).notNull(),
    frequency: text("frequency", { enum: FREQUENCIES }).notNull(),
    /** every N units */
    intervalCount: integer("interval_count").notNull().default(1),
    /** weekly: 0-6 (Sun-Sat) */
    weekday: integer("weekday"),
    /** monthly/yearly: 1-31 (clamped to month end) */
    dayOfMonth: integer("day_of_month"),
    monthOfYear: integer("month_of_year"),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    maxCount: integer("max_count"),
    amountModel: text("amount_model", { enum: AMOUNT_MODELS }).notNull().default("fixed"),
    /** Signed minor units; for variable it is the estimate. */
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    transferToAccountId: uuid("transfer_to_account_id").references(() => account.id),
    categoryId: uuid("category_id").references(() => category.id),
    payeeId: uuid("payee_id").references(() => payee.id),
    notes: text("notes"),
    postingMode: text("posting_mode", { enum: POSTING_MODES }).notNull().default("confirm"),
    active: boolean("active").notNull().default(true),
    /** Occurrences generated up to this date (rolling horizon). */
    generatedThrough: date("generated_through", { mode: "string" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("recurring_template_household_active_idx").on(t.householdId, t.active),
    index("recurring_template_account_idx").on(t.accountId),
  ],
);

export const OCCURRENCE_STATUSES = ["scheduled", "pending_confirm", "posted", "skipped"] as const;
export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number];

export const recurringOccurrence = pgTable(
  "recurring_occurrence",
  {
    id: id(),
    householdId: householdId(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => recurringTemplate.id),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: text("status", { enum: OCCURRENCE_STATUSES }).notNull().default("scheduled"),
    /** Per-occurrence override of the template amount. */
    amount: minor("amount"),
    transactionId: uuid("transaction_id").references(() => transaction.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("recurring_occurrence_template_due_uq").on(t.templateId, t.dueDate),
    index("recurring_occurrence_household_due_idx").on(t.householdId, t.status, t.dueDate),
    index("recurring_occurrence_transaction_idx").on(t.transactionId),
  ],
);

export const BILL_STATUSES = ["upcoming", "paid", "overdue", "skipped"] as const;

/** One row per due instance of a bill. */
export const bill = pgTable(
  "bill",
  {
    id: id(),
    householdId: householdId(),
    templateId: uuid("template_id").references(() => recurringTemplate.id),
    occurrenceId: uuid("occurrence_id").references(() => recurringOccurrence.id),
    name: text("name").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    accountId: uuid("account_id").references(() => account.id),
    categoryId: uuid("category_id").references(() => category.id),
    payeeId: uuid("payee_id").references(() => payee.id),
    /** Days before due date to remind, e.g. [7, 3, 1]. */
    reminderLeadDays: jsonb("reminder_lead_days").$type<number[]>().notNull().default([7, 3, 1]),
    status: text("status", { enum: BILL_STATUSES }).notNull().default("upcoming"),
    paidTransactionId: uuid("paid_transaction_id").references(() => transaction.id),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("bill_household_status_due_idx").on(t.householdId, t.status, t.dueDate),
    index("bill_template_idx").on(t.templateId),
  ],
);

export const SUBSCRIPTION_STATUSES = ["active", "paused", "cancelled"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const subscription = pgTable(
  "subscription",
  {
    id: id(),
    householdId: householdId(),
    templateId: uuid("template_id").references(() => recurringTemplate.id),
    name: text("name").notNull(),
    payeeId: uuid("payee_id").references(() => payee.id),
    categoryId: uuid("category_id").references(() => category.id),
    accountId: uuid("account_id").references(() => account.id),
    /** Positive minor units per billing cycle. */
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    frequency: text("frequency", { enum: FREQUENCIES }).notNull().default("monthly"),
    intervalCount: integer("interval_count").notNull().default(1),
    nextChargeDate: date("next_charge_date", { mode: "string" }),
    status: text("status", { enum: SUBSCRIPTION_STATUSES }).notNull().default("active"),
    startedOn: date("started_on", { mode: "string" }),
    cancelledOn: date("cancelled_on", { mode: "string" }),
    detected: boolean("detected").notNull().default(false),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("subscription_household_status_idx").on(t.householdId, t.status)],
);

export const subscriptionPrice = pgTable(
  "subscription_price",
  {
    id: id(),
    householdId: householdId(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscription.id),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    transactionId: uuid("transaction_id").references(() => transaction.id),
    createdAt: createdAt(),
  },
  (t) => [index("subscription_price_subscription_idx").on(t.subscriptionId, t.effectiveDate)],
);

export const INSTALLMENT_STATUSES = ["active", "completed", "cancelled"] as const;
export const INSTALLMENT_PAYMENT_STATUSES = ["scheduled", "paid", "skipped"] as const;

export const installmentPlan = pgTable(
  "installment_plan",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    totalAmount: minor("total_amount").notNull(),
    currency: text("currency").notNull(),
    paymentCount: integer("payment_count").notNull(),
    frequency: text("frequency", { enum: FREQUENCIES }).notNull().default("monthly"),
    intervalCount: integer("interval_count").notNull().default(1),
    firstDate: date("first_date", { mode: "string" }).notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    categoryId: uuid("category_id").references(() => category.id),
    payeeId: uuid("payee_id").references(() => payee.id),
    feeAmount: minor("fee_amount"),
    interestRate: numeric("interest_rate", { precision: 9, scale: 4 }),
    status: text("status", { enum: INSTALLMENT_STATUSES }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("installment_plan_household_status_idx").on(t.householdId, t.status)],
);

export const installmentPayment = pgTable(
  "installment_payment",
  {
    id: id(),
    householdId: householdId(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => installmentPlan.id),
    sequence: integer("sequence").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    status: text("status", { enum: INSTALLMENT_PAYMENT_STATUSES }).notNull().default("scheduled"),
    transactionId: uuid("transaction_id").references(() => transaction.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("installment_payment_plan_seq_uq").on(t.planId, t.sequence),
    index("installment_payment_household_due_idx").on(t.householdId, t.status, t.dueDate),
  ],
);
