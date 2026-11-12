import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { householdId } from "./_cols";
import { user } from "./identity";

export const savedView = pgTable(
  "saved_view",
  {
    id: id(),
    householdId: householdId(),
    /** null = shared with household. */
    userId: uuid("user_id").references(() => user.id),
    name: text("name").notNull(),
    /** Which screen: "transactions", etc. */
    scope: text("scope").notNull().default("transactions"),
    filter: jsonb("filter").notNull().default({}),
    sort: jsonb("sort"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("saved_view_household_scope_idx").on(t.householdId, t.scope)],
);

export const reportDefinition = pgTable(
  "report_definition",
  {
    id: id(),
    householdId: householdId(),
    userId: uuid("user_id").references(() => user.id),
    name: text("name").notNull(),
    dimensions: jsonb("dimensions").$type<string[]>().notNull().default([]),
    measures: jsonb("measures").$type<string[]>().notNull().default([]),
    filters: jsonb("filters").notNull().default({}),
    chartType: text("chart_type").notNull().default("bar"),
    /** Optional cron-like schedule for emailed/notified reports. */
    schedule: text("schedule"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("report_definition_household_idx").on(t.householdId)],
);

export const dashboardLayout = pgTable(
  "dashboard_layout",
  {
    id: id(),
    householdId: householdId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    layout: jsonb("layout").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("dashboard_layout_household_user_uq").on(t.householdId, t.userId)],
);

export const userPreference = pgTable(
  "user_preference",
  {
    id: id(),
    householdId: householdId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    theme: text("theme", { enum: ["system", "light", "dark"] })
      .notNull()
      .default("system"),
    privacyModeDefault: boolean("privacy_mode_default").notNull().default(false),
    locale: text("locale"),
    /** Remaining preferences, free-form. */
    data: jsonb("data").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("user_preference_household_user_uq").on(t.householdId, t.userId)],
);

export const transactionTemplate = pgTable(
  "transaction_template",
  {
    id: id(),
    householdId: householdId(),
    name: text("name").notNull(),
    /** Partial transaction payload (account, payee, category, amount, tags, ...). */
    payload: jsonb("payload").notNull().default({}),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("transaction_template_household_idx").on(t.householdId)],
);

export const CUSTOM_FIELD_TYPES = ["text", "number", "date", "boolean", "select"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const customFieldDefinition = pgTable(
  "custom_field_definition",
  {
    id: id(),
    householdId: householdId(),
    /** Key used inside transaction.custom_fields. */
    key: text("key").notNull(),
    name: text("name").notNull(),
    type: text("type", { enum: CUSTOM_FIELD_TYPES }).notNull(),
    options: jsonb("options").$type<string[]>(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex("custom_field_definition_household_key_uq").on(t.householdId, t.key)],
);
