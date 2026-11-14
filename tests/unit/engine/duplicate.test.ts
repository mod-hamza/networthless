import { describe, expect, it } from "vitest";
import { findDuplicates, scoreDuplicate, trigramSimilarity, trigrams, type DupTx } from "@/lib/engine";

const tx = (over: Partial<DupTx> = {}): DupTx => ({
  accountId: "acc1",
  amount: -4250n,
  date: "2026-03-10",
  payee: "Spinneys Dubai",
  ...over,
});

describe("trigrams", () => {
  it("pads words pg_trgm style", () => {
    expect([...trigrams("cat")].sort()).toEqual(["  c", " ca", "at ", "cat"].sort());
  });
  it("ignores case, punctuation and repeated trigrams", () => {
    expect(trigrams("CAT!")).toEqual(trigrams("cat"));
    expect(trigrams("aaaa").size).toBe(trigrams("aaaa aaaa").size);
  });
  it("is empty for blank text", () => {
    expect(trigrams("  ...  ").size).toBe(0);
  });
});

describe("trigramSimilarity", () => {
  it("is 1 for equal and 0 for disjoint or empty", () => {
    expect(trigramSimilarity("cat", "cat")).toBe(1);
    expect(trigramSimilarity("cat", "xyz")).toBe(0);
    expect(trigramSimilarity("", "")).toBe(0);
    expect(trigramSimilarity("cat", "")).toBe(0);
  });
  it("is Jaccard over trigram sets", () => {
    // cat: {"  c"," ca","cat","at "}; car: {"  c"," ca","car","ar "}: 2 shared / 6 union
    expect(trigramSimilarity("cat", "car")).toBeCloseTo(1 / 3, 10);
  });
  it("is symmetric and normalizes noise", () => {
    expect(trigramSimilarity("SPINNEYS DUBAI 0231", "Spinneys-Dubai 0231")).toBe(1);
    expect(trigramSimilarity("netflix", "netflix.com")).toBe(trigramSimilarity("netflix.com", "netflix"));
    expect(trigramSimilarity("Spinneys Dubai 0231", "Spinneys Dubai 0232")).toBeGreaterThan(0.6);
  });
});

describe("scoreDuplicate", () => {
  it("scores an identical transaction as 1", () => {
    expect(scoreDuplicate(tx(), tx())).toEqual({ isCandidate: true, score: 1, days: 0, similarity: 1 });
  });
  it("decays with date distance (3 days, same payee = 0.625)", () => {
    const s = scoreDuplicate(tx(), tx({ date: "2026-03-13" }));
    expect(s.isCandidate).toBe(true);
    expect(s.days).toBe(3);
    expect(s.score).toBeCloseTo(0.625, 10);
    expect(scoreDuplicate(tx(), tx({ date: "2026-03-07" })).score).toBeCloseTo(0.625, 10);
  });
  it("rejects beyond 3 days", () => {
    const s = scoreDuplicate(tx(), tx({ date: "2026-03-14" }));
    expect(s.isCandidate).toBe(false);
    expect(s.score).toBe(0);
  });
  it("requires same account and exact amount", () => {
    expect(scoreDuplicate(tx(), tx({ accountId: "acc2" })).isCandidate).toBe(false);
    expect(scoreDuplicate(tx(), tx({ amount: -4251n })).isCandidate).toBe(false);
    expect(scoreDuplicate(tx(), tx({ amount: 4250n })).isCandidate).toBe(false);
  });
  it("keeps a floor of 0.5 * dateScore for different payees", () => {
    const s = scoreDuplicate(tx(), tx({ payee: "zzz qqq" }));
    expect(s.isCandidate).toBe(true);
    expect(s.score).toBeCloseTo(0.5, 10);
  });
  it("works across month and year boundaries", () => {
    const s = scoreDuplicate(tx({ date: "2026-12-31" }), tx({ date: "2027-01-02" }));
    expect(s.days).toBe(2);
    expect(s.isCandidate).toBe(true);
    expect(scoreDuplicate(tx({ date: "2028-02-28" }), tx({ date: "2028-03-02" })).days).toBe(3); // leap day between
  });
});

describe("findDuplicates", () => {
  const existing: DupTx[] = [
    tx({ id: "far", date: "2026-03-20" }),
    tx({ id: "near-diff-payee", date: "2026-03-10", payee: "Carrefour" }),
    tx({ id: "exact", date: "2026-03-10" }),
    tx({ id: "other-acc", accountId: "acc9" }),
    tx({ id: "3d", date: "2026-03-13" }),
  ];
  it("returns only candidates, best first", () => {
    const r = findDuplicates(tx(), existing);
    expect(r.map((x) => x.tx.id)).toEqual(["exact", "3d", "near-diff-payee"]);
    expect(r[0]!.score).toBe(1);
  });
  it("applies minScore", () => {
    expect(findDuplicates(tx(), existing, 0.6).map((x) => x.tx.id)).toEqual(["exact", "3d"]);
    expect(findDuplicates(tx(), existing, 1.01)).toEqual([]);
  });
  it("keeps input order for equal scores and handles empty lists", () => {
    const twins = [tx({ id: "a" }), tx({ id: "b" })];
    expect(findDuplicates(tx(), twins).map((x) => x.tx.id)).toEqual(["a", "b"]);
    expect(findDuplicates(tx(), [])).toEqual([]);
  });
});
