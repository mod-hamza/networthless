import { composeSummary } from "@/server/services/summaries";
import { emitEvent } from "./events";
import { register } from "./registry";
import { runForHouseholds } from "./system";

/** Scheduled summaries (PRD 6.15). UTC cron like every other job. The orchestrator calls registerSummaryJobs() once at startup. */
export const SUMMARY_JOBS = {
  "summary.weekly": "0 8 * * 1",
  "summary.monthly": "0 8 1 * *",
} as const;

export function registerSummaryJobs(): void {
  for (const [name, kind] of [
    ["summary.weekly", "weekly"],
    ["summary.monthly", "monthly"],
  ] as const) {
    register(name, SUMMARY_JOBS[name], () =>
      runForHouseholds(name, async (ctx) => {
        const s = await composeSummary(ctx, kind);
        await emitEvent(ctx.householdId, { type: s.event, title: s.title, body: s.body, url: s.url, dedupeKey: s.dedupeKey });
        return { period: s.period };
      }),
    );
  }
}
