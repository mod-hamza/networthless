import {
  type AnyPgColumn,
  boolean,
  date,
  index,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { FX_SOURCES, householdId, minor } from "./_cols";
import { account } from "./accounts";
import { CATEGORIZATION_SOURCES, category, payee, tag } from "./categorization";
import { project } from "./shared";

export const TRANSACTION_TYPES = ["expense", "income", "transfer"] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];
export const TRANSACTION_STATUSES = ["draft", "pending", "cleared"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];
export const REIMBURSEMENT_STATUSES = ["none", "expected", "received"] as const;
export type ReimbursementStatus = (typeof REIMBURSEMENT_STATUSES)[number];

export const transaction = pgTable(
  "transaction",
  {
    id: id(),
    householdId: householdId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => account.id),
    date: date("date", { mode: "string" }).notNull(),
    /** Signed minor units in `currency` (account currency). Negative = outflow. */
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    amountBase: minor("amount_base").notNull(),
    /** units of base currency per 1 unit of `currency`, decimal string. */
    fxRate: numeric("fx_rate", { precision: 28, scale: 12 }).notNull().default("1"),
    fxRateDate: date("fx_rate_date", { mode: "string" }),
    fxRateSource: text("fx_rate_source", { enum: FX_SOURCES }).notNull().default("auto"),
    type: text("type", { enum: TRANSACTION_TYPES }).notNull(),
    status: text("status", { enum: TRANSACTION_STATUSES }).notNull().default("cleared"),
    payeeId: uuid("payee_id").references(() => payee.id),
    /** Original bank-style string, kept for rule matching. */
    rawPayee: text("raw_payee"),
    notes: text("notes"),
    projectId: uuid("project_id").references(() => project.id),
    /** Shared by both legs of a transfer. */
    transferId: uuid("transfer_id"),
    /** Fee transaction -> the transfer leg it belongs to. */
    linkedToTransactionId: uuid("linked_to_transaction_id").references((): AnyPgColumn => transaction.id),
    refundOfTransactionId: uuid("refund_of_transaction_id").references((): AnyPgColumn => transaction.id),
    reimbursable: boolean("reimbursable").notNull().default(false),
    reimbursementStatus: text("reimbursement_status", { enum: REIMBURSEMENT_STATUSES }).notNull().default("none"),
    reimbursedAmount: minor("reimbursed_amount"),
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    categorizationSource: text("categorization_source", { enum: CATEGORIZATION_SOURCES }),
    categorizationConfidence: real("categorization_confidence"),
    /** FK-less on purpose (recurring.ts references transaction). */
    recurringOccurrenceId: uuid("recurring_occurrence_id"),
    attachmentId: uuid("attachment_id"),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("transaction_household_date_idx").on(t.householdId, t.date),
    index("transaction_household_account_date_idx").on(t.householdId, t.accountId, t.date),
    index("transaction_household_payee_idx").on(t.householdId, t.payeeId),
    index("transaction_household_status_idx").on(t.householdId, t.status),
    index("transaction_household_project_idx").on(t.householdId, t.projectId),
    index("transaction_transfer_idx").on(t.transferId),
    index("transaction_refund_of_idx").on(t.refundOfTransactionId),
    index("transaction_linked_to_idx").on(t.linkedToTransactionId),
    index("transaction_recurring_occurrence_idx").on(t.recurringOccurrenceId),
    index("transaction_household_deleted_idx").on(t.householdId, t.deletedAt),
  ],
);

export const transactionSplit = pgTable(
  "transaction_split",
  {
    id: id(),
    householdId: householdId(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transaction.id),
    categoryId: uuid("category_id").references(() => category.id),
    /** Signed minor units in the transaction currency. Splits sum to transaction.amount. */
    amount: minor("amount").notNull(),
    /** Same sign convention, in base currency. */
    amountBase: minor("amount_base"),
    note: text("note"),
    projectId: uuid("project_id").references(() => project.id),
    excludeFromBudget: boolean("exclude_from_budget").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("transaction_split_transaction_idx").on(t.transactionId),
    index("transaction_split_household_category_idx").on(t.householdId, t.categoryId),
    index("transaction_split_household_project_idx").on(t.householdId, t.projectId),
  ],
);

export const transactionTag = pgTable(
  "transaction_tag",
  {
    householdId: householdId(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transaction.id),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tag.id),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.tagId] }),
    index("transaction_tag_tag_idx").on(t.householdId, t.tagId),
  ],
);
