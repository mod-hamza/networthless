import { scanAnomalies } from "@/server/services/anomalies";
import { scanDuplicates } from "@/server/services/duplicates";
import { register } from "./registry";
import { runForHouseholds } from "./system";

/** Daily intelligence jobs (PRD 6.13). The orchestrator calls this once at startup. */
export const INTEL_JOBS = {
  "duplicates.scan": "30 3 * * *",
  "anomalies.scan": "45 3 * * *",
} as const;

export function registerIntelJobs(): void {
  register("duplicates.scan", INTEL_JOBS["duplicates.scan"], () =>
    runForHouseholds("duplicates.scan", (ctx) => scanDuplicates(ctx, {})),
  );
  register("anomalies.scan", INTEL_JOBS["anomalies.scan"], () =>
    runForHouseholds("anomalies.scan", (ctx) => scanAnomalies(ctx, {})),
  );
}
