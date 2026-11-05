/**
 * Client IP resolution. X-Forwarded-For is honored ONLY when TRUSTED_PROXIES is set
 * (comma-separated IPv4 addresses or IPv4 CIDRs). The immediate peer is assumed to be one of
 * those proxies; we walk the header right to left and return the first address that is not a trusted proxy.
 * Without TRUSTED_PROXIES returns null (no per-IP limiting, per-email limiting still applies).
 */
function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function isTrusted(ip: string, trusted: string[]): boolean {
  for (const entry of trusted) {
    if (entry === ip) return true;
    const [base, bits] = entry.split("/");
    if (bits === undefined) continue;
    const a = ipv4ToInt(ip);
    const b = ipv4ToInt(base);
    const n = Number(bits);
    if (a === null || b === null || !Number.isInteger(n) || n < 0 || n > 32) continue;
    const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
    if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}

export function clientIp(
  xForwardedFor: string | null | undefined,
  trustedProxies: string | undefined = process.env.TRUSTED_PROXIES,
): string | null {
  const trusted = (trustedProxies ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (trusted.length === 0 || !xForwardedFor) return null;
  const chain = xForwardedFor
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!isTrusted(chain[i], trusted)) return chain[i].slice(0, 64);
  }
  return chain[0]?.slice(0, 64) ?? null;
}
