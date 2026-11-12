import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id, updatedAt } from "./_helpers";
import { bytea, householdId } from "./_cols";
import { user } from "./identity";

export const NOTIFICATION_EVENTS = [
  "bill_due",
  "bill_overdue",
  "budget_threshold",
  "anomaly",
  "subscription_price_change",
  "goal_milestone",
  "recurring_confirmation",
  "receipt_review",
  "agent_approval",
  "weekly_insights",
  "scheduled_report",
  "backup_failed",
  "fx_fetch_failing",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];
export const CHANNEL_TYPES = ["telegram", "discord", "ntfy", "webhook"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const notification = pgTable(
  "notification",
  {
    id: id(),
    householdId: householdId(),
    /** null = visible to all household members. */
    userId: uuid("user_id").references(() => user.id),
    event: text("event", { enum: NOTIFICATION_EVENTS }).notNull(),
    title: text("title").notNull(),
    body: text("body"),
    /** Deep link or entity reference. */
    link: text("link"),
    data: jsonb("data").notNull().default({}),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("notification_household_user_read_idx").on(t.householdId, t.userId, t.readAt),
    index("notification_household_created_idx").on(t.householdId, t.createdAt),
  ],
);

export const notificationChannel = pgTable(
  "notification_channel",
  {
    id: id(),
    householdId: householdId(),
    type: text("type", { enum: CHANNEL_TYPES }).notNull(),
    name: text("name").notNull(),
    /** Encrypted JSON (URL, tokens, HMAC secret). Never returned to clients or agent. */
    encryptedConfig: bytea("encrypted_config").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("notification_channel_household_idx").on(t.householdId)],
);

export const notificationRoute = pgTable(
  "notification_route",
  {
    id: id(),
    householdId: householdId(),
    event: text("event", { enum: NOTIFICATION_EVENTS }).notNull(),
    /** Channel ids; in-app is always on unless `inApp` is false. */
    channelIds: jsonb("channel_ids").$type<string[]>().notNull().default([]),
    inApp: boolean("in_app").notNull().default(true),
    /** "HH:MM" in household timezone. */
    quietStart: text("quiet_start"),
    quietEnd: text("quiet_end"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("notification_route_household_event_idx").on(t.householdId, t.event)],
);

export const DELIVERY_STATUSES = ["pending", "sent", "failed"] as const;

export const notificationDelivery = pgTable(
  "notification_delivery",
  {
    id: id(),
    householdId: householdId(),
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => notification.id),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => notificationChannel.id),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("notification_delivery_household_status_idx").on(t.householdId, t.status, t.nextAttemptAt),
    index("notification_delivery_notification_idx").on(t.notificationId),
  ],
);
