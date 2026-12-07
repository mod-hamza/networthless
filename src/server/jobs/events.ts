import { db } from "@/db";
import { emit, type NotifyEvent } from "@/server/services/notifications";

/** JSON-safe copy (bigint to string) so payloads fit in job_log.meta. */
export function jsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

/** Job-side event entry point: creates the in-app notification and queues routed deliveries. */
export async function emitEvent(householdId: string, event: NotifyEvent) {
  return emit(db, householdId, event);
}
