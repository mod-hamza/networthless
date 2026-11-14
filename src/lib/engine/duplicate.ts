import { diffDays } from "./cal";

/**
 * Duplicate-transaction heuristics (PRD 6.13). Hard gate: same account and exactly the same amount and
 * |days apart| <= MAX_DAYS. Among gate-passing pairs, score = 0.5 * dateScore + 0.5 * payeeSimilarity, where
 * dateScore = 1 - days / (MAX_DAYS + 1) and payeeSimilarity is trigram Jaccard (pg_trgm style).
 */
export const MAX_DAYS = 3;

export type DupTx = { id?: string; accountId: string; amount: bigint; date: string; payee: string };

/** pg_trgm style: lowercase, alphanumeric words, each padded with two leading and one trailing space. */
export function trigrams(text: string): Set<string> {
  const out = new Set<string>();
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const w of words) {
    const p = `  ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  }
  return out;
}

/** Jaccard similarity of trigram sets, 0..1. Two empty strings count as 0 (no evidence). */
export function trigramSimilarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return shared / (A.size + B.size - shared);
}

export type DupScore = { isCandidate: boolean; score: number; days: number; similarity: number };

export function scoreDuplicate(a: DupTx, b: DupTx): DupScore {
  const days = Math.abs(diffDays(a.date, b.date));
  const similarity = trigramSimilarity(a.payee, b.payee);
  const isCandidate = a.accountId === b.accountId && a.amount === b.amount && days <= MAX_DAYS;
  const score = isCandidate ? 0.5 * (1 - days / (MAX_DAYS + 1)) + 0.5 * similarity : 0;
  return { isCandidate, score, days, similarity };
}

/** Candidates for `tx` among `existing`, best first (ties keep input order). */
export function findDuplicates(tx: DupTx, existing: DupTx[], minScore = 0): (DupScore & { tx: DupTx })[] {
  return existing
    .map((e, i) => ({ ...scoreDuplicate(tx, e), tx: e, i }))
    .filter((r) => r.isCandidate && r.score >= minScore)
    .sort((x, y) => y.score - x.score || x.i - y.i)
    .map(({ i: _i, ...r }) => r);
}
