import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";

export const ROLES = ["owner", "admin", "member", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const user = pgTable(
  "user",
  {
    id: id(),
    email: text("email").notNull(), // stored lowercased
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex("user_email_uq").on(t.email)],
);

export const household = pgTable("household", {
  id: id(),
  name: text("name").notNull(),
  baseCurrency: text("base_currency").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  /** 0 = Sunday ... 6 = Saturday */
  firstDayOfWeek: integer("first_day_of_week").notNull().default(1),
  trashRetentionDays: integer("trash_retention_days").notNull().default(30),
  agentLogRetentionDays: integer("agent_log_retention_days").notNull().default(180),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
});

export const householdMember = pgTable(
  "household_member",
  {
    id: id(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    role: text("role", { enum: ROLES }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("household_member_uq").on(t.householdId, t.userId),
    index("household_member_user_idx").on(t.userId),
  ],
);

export const session = pgTable(
  "session",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    /** Active household for this session. */
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id),
    /** sha256 hex of the cookie token. The raw token is never stored. */
    tokenHash: text("token_hash").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("session_token_uq").on(t.tokenHash), index("session_user_idx").on(t.userId)],
);

/** One row per login try (success or failure). Drives rate limiting and progressive lockout. */
export const loginAttempt = pgTable(
  "login_attempt",
  {
    id: id(),
    email: text("email"),
    ip: text("ip"),
    success: boolean("success").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("login_attempt_email_idx").on(t.email, t.createdAt),
    index("login_attempt_ip_idx").on(t.ip, t.createdAt),
  ],
);

/** Stub for Phase 5 (MCP/Telegram). Not used yet. */
export const apiToken = pgTable("api_token", {
  id: id(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => household.id),
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
