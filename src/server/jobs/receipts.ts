import { runQueuedReceipts } from "@/server/services/receipts";
import { register } from "./registry";

export const RECEIPT_JOBS = { "receipts.process": "* * * * *" } as const;

/**
 * Receipt OCR queue worker (PRD 6.11). The per-minute cron is the safety net; uploads also send a pg-boss message
 * for an immediate run. The orchestrator must call this once at startup (jobs/index.ts).
 */
export function registerReceiptJobs(): void {
  register("receipts.process", RECEIPT_JOBS["receipts.process"], () => runQueuedReceipts());
}
