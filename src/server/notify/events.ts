import type { ChannelType, NotificationEvent } from "@/db/schema/notifications";

/**
 * PRD 6.14 event types. Pure module with type-only imports: safe to import from client components
 * (the schema module itself must not reach the browser bundle).
 */
export const EVENT_TYPES = [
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
] as const satisfies readonly NotificationEvent[];
export type EventType = (typeof EVENT_TYPES)[number];

// Compile-time guard: fails if the schema gains an event this list lacks.
type _Missing = Exclude<NotificationEvent, EventType>;
const _exhaustive: [_Missing] extends [never] ? true : never = true;
void _exhaustive;

export const EVENT_LABELS: Record<EventType, string> = {
  bill_due: "Bill due",
  bill_overdue: "Bill overdue",
  budget_threshold: "Budget threshold reached",
  anomaly: "Unusual transaction",
  subscription_price_change: "Subscription price change",
  goal_milestone: "Goal milestone",
  recurring_confirmation: "Recurring item needs confirming",
  receipt_review: "Receipt ready for review",
  agent_approval: "Agent action needs approval",
  weekly_insights: "Weekly insights",
  scheduled_report: "Scheduled report",
  backup_failed: "Backup failed",
  fx_fetch_failing: "FX rate fetch failing",
};

export const CHANNEL_LABELS: Record<ChannelType, string> = {
  telegram: "Telegram",
  discord: "Discord",
  ntfy: "ntfy",
  webhook: "Webhook",
};
