import { databaseUrl } from "@/db";
import "./handlers";
import { registerIntelJobs } from "./intel";
registerIntelJobs();
import { registerSummaryJobs } from "./summaries";
registerSummaryJobs();
import { registerReceiptJobs } from "./receipts";
registerReceiptJobs();
import { register, registry, type JobDef, type JobHandler } from "./registry";

export { register };
export type { JobHandler };
export { emitEvent } from "./events";
export { JOBS, purgeTrash } from "./handlers";
export { runForHouseholds, systemCtx } from "./system";

type BossLike = {
  start(): Promise<unknown>;
  on(event: string, cb: (...a: unknown[]) => void): unknown;
  createQueue(name: string): Promise<void>;
  schedule(name: string, cron: string, data: object | null, opts: { tz: string }): Promise<void>;
  work(name: string, handler: (jobs: unknown[]) => Promise<unknown>): Promise<string>;
  stop(): Promise<void>;
};

const g = globalThis as unknown as { __nwBoss?: Promise<BossLike> };

async function wire(boss: BossLike, def: JobDef) {
  await boss.createQueue(def.name);
  if (def.cron) await boss.schedule(def.name, def.cron, null, { tz: "UTC" });
  await boss.work(def.name, async () => {
    await def.handler();
  });
}

/** Start pg-boss once per process (same DATABASE_URL, schema "pgboss") and wire every registered job. */
export function startJobs(): Promise<BossLike> {
  g.__nwBoss ??= (async () => {
    const { PgBoss } = await import("pg-boss");
    const boss = new PgBoss({ connectionString: databaseUrl(), schema: "pgboss" }) as unknown as BossLike;
    boss.on("error", (e) => console.error("[jobs] pg-boss error", e));
    await boss.start();
    for (const def of registry.values()) await wire(boss, def);
    return boss;
  })().catch((e) => {
    g.__nwBoss = undefined;
    throw e;
  });
  return g.__nwBoss;
}

/** Run a registered job immediately in this process (admin "run now"). Not queued. */
export async function runJobNow(name: string): Promise<unknown> {
  const def = registry.get(name);
  if (!def) throw new Error(`Unknown job: ${name}`);
  return def.handler();
}

export function listJobs(): { name: string; cron?: string }[] {
  return [...registry.values()].map(({ name, cron }) => ({ name, cron }));
}
