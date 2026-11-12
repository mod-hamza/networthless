import { boolean, date, index, integer, numeric, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";

export const contact = pgTable(
  "contact",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("contact_household_idx").on(t.householdId)],
);

export const project = pgTable(
  "project",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    budgetAmount: minor("budget_amount"),
    budgetCurrency: text("budget_currency"),
    excludeFromBudgets: boolean("exclude_from_budgets").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("project_household_idx").on(t.householdId, t.archived)],
);

export const SPLIT_MODES = ["equal", "exact", "percent", "shares"] as const;
export type SplitMode = (typeof SPLIT_MODES)[number];

export const sharedExpense = pgTable(
  "shared_expense",
  {
    id: id(),
    householdId: householdId(),
    /** Real transaction for the owner's side, when the owner paid or recorded one. FK-less (avoids a cycle). */
    transactionId: uuid("transaction_id"),
    /** null = the owner paid. */
    payerContactId: uuid("payer_contact_id").references(() => contact.id),
    description: text("description").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    totalAmount: minor("total_amount").notNull(),
    currency: text("currency").notNull(),
    splitMode: text("split_mode", { enum: SPLIT_MODES }).notNull().default("equal"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("shared_expense_household_date_idx").on(t.householdId, t.date),
    index("shared_expense_payer_idx").on(t.payerContactId),
    index("shared_expense_transaction_idx").on(t.transactionId),
  ],
);

export const sharedExpenseShare = pgTable(
  "shared_expense_share",
  {
    id: id(),
    householdId: householdId(),
    sharedExpenseId: uuid("shared_expense_id")
      .notNull()
      .references(() => sharedExpense.id),
    /** null = the owner's own share. */
    contactId: uuid("contact_id").references(() => contact.id),
    amount: minor("amount").notNull(),
    percent: numeric("percent", { precision: 7, scale: 4 }),
    shares: integer("shares"),
    createdAt: createdAt(),
  },
  (t) => [
    index("shared_expense_share_expense_idx").on(t.sharedExpenseId),
    index("shared_expense_share_household_contact_idx").on(t.householdId, t.contactId),
  ],
);

/** Positive amount = contact paid the owner; negative = owner paid the contact. Per currency. */
export const settlement = pgTable(
  "settlement",
  {
    id: id(),
    householdId: householdId(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id),
    date: date("date", { mode: "string" }).notNull(),
    amount: minor("amount").notNull(),
    currency: text("currency").notNull(),
    /** Optional transfer/income transaction recording the cash movement. */
    transactionId: uuid("transaction_id"),
    note: text("note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("settlement_household_contact_idx").on(t.householdId, t.contactId, t.date)],
);
