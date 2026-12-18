/** Simple fixed-window limiter, process local. One bucket per API token. */
export const MCP_LIMIT_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

const g = globalThis as unknown as { __nwMcpRate?: Map<string, { start: number; n: number }> };
const buckets = () => (g.__nwMcpRate ??= new Map<string, { start: number; n: number }>());

/** Returns seconds to wait when the token is over the limit, else null. */
export function hitMcpLimit(tokenId: string, now = Date.now(), limit = MCP_LIMIT_PER_MINUTE): number | null {
  const map = buckets();
  let b = map.get(tokenId);
  if (!b || now - b.start >= WINDOW_MS) {
    b = { start: now, n: 0 };
    map.set(tokenId, b);
    if (map.size > 5000) for (const [k, v] of map) if (now - v.start >= WINDOW_MS) map.delete(k);
  }
  b.n += 1;
  return b.n > limit ? Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000)) : null;
}

export function resetMcpLimits() {
  buckets().clear();
}
