/**
 * Pure helpers for the learned categorization mapping. No I/O.
 *
 * Feature keys stored in categorization_feedback.feature:
 *   payee:<payeeId>      strongest signal
 *   tok:<token token>    first two meaningful tokens of the raw payee string
 */

/** Auto-apply when confidence is strictly above this. */
export const LEARNED_THRESHOLD = 0.8;
/** Same correction this many times for one payee/token prompts "Create a rule?". */
export const SUGGEST_RULE_COUNT = 3;
/** Recency half-life of a correction, in days. */
export const HALF_LIFE_DAYS = 90;
/** Pseudo-count smoothing: confidence = w / (total + K). 3 fresh corrections -> 0.857, 2 -> 0.8. */
const SMOOTHING = 0.5;

const NOISE = new Set([
  "pos", "card", "purchase", "payment", "debit", "credit", "visa", "mastercard", "mc", "ach", "the", "and",
  "inc", "llc", "ltd", "www", "com", "online", "pmt", "txn", "ref", "recurring", "auth",
]);

/** Lowercase, letters only, drop short and noise tokens, keep the first two. Returns null when nothing is left. */
export function normalizeToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !NOISE.has(t));
  if (tokens.length === 0) return null;
  return tokens.slice(0, 2).join(" ");
}

/** Ordered feature keys for a transaction. Most specific first. */
export function featuresFor(p: { payeeId?: string | null; rawPayee?: string | null; payeeName?: string | null }): string[] {
  const out: string[] = [];
  if (p.payeeId) out.push(`payee:${p.payeeId}`);
  const tok = normalizeToken(p.rawPayee) ?? normalizeToken(p.payeeName);
  if (tok) out.push(`tok:${tok}`);
  return out;
}

export type FeedbackLike = { feature: string; categoryId: string; count: number; lastCorrectedAt: Date };

/** count weighted by recency. */
export function weightOf(row: FeedbackLike, now: Date): number {
  const ageDays = Math.max(0, (now.getTime() - row.lastCorrectedAt.getTime()) / 86_400_000);
  return row.count * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

/** Best category over all matching features. Confidence is the category's share of the feature's weight, smoothed. */
export function scoreLearned(rows: FeedbackLike[], now: Date = new Date()): { categoryId: string; confidence: number; feature: string } | null {
  const byFeature = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = byFeature.get(r.feature) ?? new Map<string, number>();
    m.set(r.categoryId, (m.get(r.categoryId) ?? 0) + weightOf(r, now));
    byFeature.set(r.feature, m);
  }
  let best: { categoryId: string; confidence: number; feature: string } | null = null;
  for (const [feature, cats] of byFeature) {
    let total = 0;
    for (const w of cats.values()) total += w;
    for (const [categoryId, w] of cats) {
      const confidence = w / (total + SMOOTHING);
      if (!best || confidence > best.confidence) best = { categoryId, confidence, feature };
    }
  }
  return best;
}
