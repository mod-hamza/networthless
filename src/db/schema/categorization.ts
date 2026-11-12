import {
  type AnyPgColumn,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId, minor } from "./_cols";

export const CATEGORY_TYPES = ["expense", "income"] as const;
export type CategoryType = (typeof CATEGORY_TYPES)[number];

export const category = pgTable(
  "category",
  {
    id: id(),
    householdId: householdId(),
    parentId: uuid("parent_id").references((): AnyPgColumn => category.id),
    name: text("name").notNull(),
    type: text("type", { enum: CATEGORY_TYPES }).notNull().default("expense"),
    color: text("color"),
    icon: text("icon"),
    sortOrder: integer("sort_order").notNull().default(0),
    archived: boolean("archived").notNull().default(false),
    /** System categories such as "Fees" and "Uncategorized". */
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("category_household_idx").on(t.householdId, t.type),
    index("category_parent_idx").on(t.parentId),
  ],
);

export const tag = pgTable(
  "tag",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    color: text("color"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("tag_household_name_idx").on(t.householdId, t.name)],
);

export const payee = pgTable(
  "payee",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    defaultCategoryId: uuid("default_category_id").references(() => category.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("payee_household_name_idx").on(t.householdId, t.name)],
);

export const payeeAlias = pgTable(
  "payee_alias",
  {
    id: id(),
    householdId: householdId(),
    payeeId: uuid("payee_id")
      .notNull()
      .references(() => payee.id),
    alias: text("alias").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payee_alias_household_alias_uq").on(t.householdId, t.alias),
    index("payee_alias_payee_idx").on(t.payeeId),
  ],
);

export const RULE_ACTION_TYPES = [
  "set_category",
  "add_tags",
  "set_payee",
  "set_project",
  "mark_reviewed",
  "link_loan_payment",
] as const;

export const rule = pgTable(
  "rule",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    /** JSON array of conditions; shape owned by the automation service. */
    conditions: jsonb("conditions").notNull().default([]),
    actions: jsonb("actions").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("rule_household_position_idx").on(t.householdId, t.position)],
);

export const CATEGORIZATION_SOURCES = ["manual", "rule", "learned", "llm", "payee_default", "import", "agent"] as const;
export type CategorizationSource = (typeof CATEGORIZATION_SOURCES)[number];

export const categorizationFeedback = pgTable(
  "categorization_feedback",
  {
    id: id(),
    householdId: householdId(),
    payeeId: uuid("payee_id").references(() => payee.id),
    /** Normalized token / payee feature the mapping keys on. */
    feature: text("feature").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => category.id),
    count: integer("count").notNull().default(1),
    lastCorrectedAt: timestamp("last_corrected_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("categorization_feedback_feature_category_uq").on(t.householdId, t.feature, t.categoryId),
    index("categorization_feedback_household_feature_idx").on(t.householdId, t.feature),
  ],
);

export const DUPLICATE_STATUSES = ["open", "merged", "kept_both", "dismissed"] as const;

export const duplicateCandidate = pgTable(
  "duplicate_candidate",
  {
    id: id(),
    householdId: householdId(),
    transactionId: uuid("transaction_id").notNull(),
    otherTransactionId: uuid("other_transaction_id").notNull(),
    similarity: numeric("similarity", { precision: 6, scale: 4 }),
    status: text("status", { enum: DUPLICATE_STATUSES }).notNull().default("open"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("duplicate_candidate_pair_uq").on(t.householdId, t.transactionId, t.otherTransactionId),
    index("duplicate_candidate_household_status_idx").on(t.householdId, t.status),
  ],
);

export const ANOMALY_KINDS = [
  "large_transaction",
  "category_pace",
  "new_payee_large",
  "subscription_price_change",
  "duplicate_charge",
] as const;
export const ANOMALY_STATUSES = ["open", "dismissed", "expected"] as const;

export const anomalyAlert = pgTable(
  "anomaly_alert",
  {
    id: id(),
    householdId: householdId(),
    kind: text("kind", { enum: ANOMALY_KINDS }).notNull(),
    status: text("status", { enum: ANOMALY_STATUSES }).notNull().default("open"),
    transactionId: uuid("transaction_id"),
    categoryId: uuid("category_id"),
    payeeId: uuid("payee_id"),
    periodStart: date("period_start", { mode: "string" }),
    amount: minor("amount"),
    currency: text("currency"),
    /** Baseline stats and explanation for the UI. */
    details: jsonb("details").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("anomaly_alert_household_status_idx").on(t.householdId, t.status, t.createdAt),
    index("anomaly_alert_transaction_idx").on(t.transactionId),
  ],
);
