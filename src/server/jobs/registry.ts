export type JobHandler = () => Promise<unknown>;
export type JobDef = { name: string; cron?: string; handler: JobHandler };

// Shared across module instances (Next dev HMR / separate bundles).
const g = globalThis as unknown as { __nwJobRegistry?: Map<string, JobDef> };
export const registry: Map<string, JobDef> = (g.__nwJobRegistry ??= new Map());

/** Declare a job. `cron` is 5-field, UTC. Without cron the job only runs via runJobNow or queue sends. */
export function register(name: string, cron: string | undefined, handler: JobHandler): void {
  registry.set(name, { name, cron, handler });
}
