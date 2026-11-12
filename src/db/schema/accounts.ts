import { sql } from "drizzle-orm";
import { boolean, date, index, integer, numeric, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";

export const ACCOUNT_TYPES = ["cash", "bank", "credit_card", "loan", "mortgage", "investment", "crypto", "asset"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const LIABILITY_ACCOUNT_TYPES = ["credit_card", "loan", "mortgage"] as const;
export const MIN_PAYMENT_RULES = ["fixed", "percent", "percent_plus_interest"] as const;

export const account = pgTable(
  "account",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    type: text("type", { enum: ACCOUNT_TYPES }).notNull(),
    currency: text("currency").notNull(),
    openingBalance: minor("opening_balance").notNull().default(sql`0`),
    openingBalanceDate: date("opening_balance_date", { mode: "string" }),
    institution: text("institution"),
    color: text("color"),
    icon: text("icon"),
    sortOrder: integer("sort_order").notNull().default(0),
    archived: boolean("archived").notNull().default(false),
    includeInNetWorth: boolean("include_in_net_worth").notNull().default(true),
    agentVisible: boolean("agent_visible").notNull().default(true),
    // Loan / mortgage detail
    apr: numeric("apr", { precision: 9, scale: 4 }),
    loanTermMonths: integer("loan_term_months"),
    loanStartDate: date("loan_start_date", { mode: "string" }),
    loanPaymentAmount: minor("loan_payment_amount"),
    // Credit card detail
    statementDay: integer("statement_day"),
    dueDay: integer("due_day"),
    creditLimit: minor("credit_limit"),
    minPaymentRule: text("min_payment_rule", { enum: MIN_PAYMENT_RULES }),
    minPaymentValue: numeric("min_payment_value", { precision: 14, scale: 4 }),
    /** Optional account loan payments normally come from. */
    loanFundingAccountId: uuid("loan_funding_account_id"),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("account_household_archived_idx").on(t.householdId, t.archived),
    index("account_household_type_idx").on(t.householdId, t.type),
  ],
);
