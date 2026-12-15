/** Per-run state shared by the service-layer hooks and the runtime (process local). */
export type RunState = { changed: number; untrustedRead: boolean };

const g = globalThis as unknown as { __nwAgentRuns?: Map<string, RunState> };
const runs = () => (g.__nwAgentRuns ??= new Map());

export function getRunState(runId: string): RunState | undefined {
  return runs().get(runId);
}

export function ensureRunState(runId: string, init: Partial<RunState> = {}): RunState {
  let s = runs().get(runId);
  if (!s) {
    s = { changed: 0, untrustedRead: false, ...init };
    runs().set(runId, s);
  }
  return s;
}

export function dropRunState(runId: string): void {
  runs().delete(runId);
}
