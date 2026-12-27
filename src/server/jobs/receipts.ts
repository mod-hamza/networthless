import { runQueuedReceipts } from "@/server/services/receipts";
import { register } from "./registry";

export const RECEIPT_JOBS = { "receipts.process": "* * * * *" } as const;

/**
 * Receipt OCR queue worker. The per-minute cron is the safety net; uploads also send a pg-boss message
 * for an immediate run. Registered once at startup by jobs/index.ts.
 */
export function registerReceiptJobs(): void {
  register("receipts.process", RECEIPT_JOBS["receipts.process"], () => runQueuedReceipts());
}
