import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "@/lib/parse/quick-add";

// 2026-03-10 is a Tuesday.
const opts = {
  today: "2026-03-10",
  defaultCurrency: "USD",
  knownCurrencies: ["USD", "EUR", "GBP", "JPY", "INR", "AED"],
};

describe("parseQuickAdd amount", () => {
  it("takes the first number with decimals", () => {
    expect(parseQuickAdd("coffee 15 AED yesterday", opts).amount).toBe("15");
    expect(parseQuickAdd("uber 32.5 aed 3 days ago", opts).amount).toBe("32.5");
  });
  it("handles thousands separators", () => {
    expect(parseQuickAdd("1,234.50 EUR lunch", opts).amount).toBe("1234.50");
  });
  it("expands k suffix", () => {
    expect(parseQuickAdd("12k rent", opts).amount).toBe("12000");
    expect(parseQuickAdd("ticket 3.5k usd", opts).amount).toBe("3500");
  });
  it("ignores zero amounts", () => {
    expect(parseQuickAdd("rent 0 usd", opts).amount).toBeUndefined();
  });
  it("returns no amount when text has no number", () => {
    const r = parseQuickAdd("no numbers here", opts);
    expect(r.amount).toBeUndefined();
    expect(r.description).toBe("no numbers here");
  });
});

describe("parseQuickAdd currency", () => {
  it("reads a known 3-letter code case-insensitively", () => {
    expect(parseQuickAdd("gym 30 usd today", opts).currency).toBe("USD");
    expect(parseQuickAdd("book 1500 jpy", opts).currency).toBe("JPY");
  });
  it("matches known codes given in lowercase", () => {
    expect(parseQuickAdd("tea 5 aed", { ...opts, knownCurrencies: ["aed"] }).currency).toBe("AED");
  });
  it("ignores 3-letter words that are not known currencies", () => {
    const r = parseQuickAdd("xyz 10 zzz", opts);
    expect(r.currency).toBe("USD");
    expect(r.description).toBe("xyz zzz");
  });
  it("maps symbols to codes", () => {
    expect(parseQuickAdd("€20 taxi", opts).currency).toBe("EUR");
    expect(parseQuickAdd("£9.99 snack", opts).currency).toBe("GBP");
    expect(parseQuickAdd("$4.50 @Starbucks #treat", opts).currency).toBe("USD");
  });
  it("falls back to default currency when none given", () => {
    expect(parseQuickAdd("lunch 12", opts).currency).toBe("USD");
  });
  it("falls back to default when the symbol's currency is not known", () => {
    expect(parseQuickAdd("¥500 tea", { ...opts, knownCurrencies: ["AED"] }).currency).toBe("USD");
  });
});

describe("parseQuickAdd dates", () => {
  it("resolves yesterday, today and tomorrow", () => {
    expect(parseQuickAdd("coffee 15 AED yesterday", opts).date).toBe("2026-03-09");
    expect(parseQuickAdd("gym 30 usd today", opts).date).toBe("2026-03-10");
    expect(parseQuickAdd("dinner 80 tomorrow", opts).date).toBe("2026-03-11");
  });
  it("resolves N days ago and N weeks ago", () => {
    expect(parseQuickAdd("uber 32.5 aed 3 days ago", opts).date).toBe("2026-03-07");
    expect(parseQuickAdd("rent 2 weeks ago", opts).date).toBe("2026-02-24");
  });
  it("resolves 'on the Nth' to this month when not after today", () => {
    expect(parseQuickAdd("rent 1200 on the 5th", opts).date).toBe("2026-03-05");
    expect(parseQuickAdd("rent 1200 on the 10th", opts).date).toBe("2026-03-10");
  });
  it("resolves 'on the Nth' to last month when after today", () => {
    expect(parseQuickAdd("salary 12000 on the 25th", opts).date).toBe("2026-02-25");
  });
  it("resolves weekday names to the most recent past day", () => {
    expect(parseQuickAdd("sold stuff 200 monday", opts).date).toBe("2026-03-09");
    expect(parseQuickAdd("groceries 60 tuesday", opts).date).toBe("2026-03-03");
  });
  it("accepts ISO dates", () => {
    expect(parseQuickAdd("invoice 2026-01-15 500 EUR", opts).date).toBe("2026-01-15");
  });
  it("defaults to today when no date is named", () => {
    expect(parseQuickAdd("lunch 12", opts).date).toBe("2026-03-10");
  });
  it("leaves date unset when today is invalid", () => {
    const r = parseQuickAdd("coffee 15 yesterday", { ...opts, today: "bogus" });
    expect(r.date).toBeUndefined();
    expect(r.amount).toBe("15");
  });
});

describe("parseQuickAdd payee and tags", () => {
  it("reads @payee and #tags", () => {
    const r = parseQuickAdd("$4.50 @Starbucks #treat", opts);
    expect(r).toMatchObject({ amount: "4.50", currency: "USD", payee: "Starbucks", tags: ["treat"], description: "" });
  });
  it("reads quoted multi-word payee and several tags", () => {
    const r = parseQuickAdd('£9.99 @"Corner Shop" #snacks #food', opts);
    expect(r.payee).toBe("Corner Shop");
    expect(r.tags).toEqual(["snacks", "food"]);
  });
  it("dedupes and lowercases tags", () => {
    const r = parseQuickAdd("@Amazon 45.00 USD yesterday #Books #books", opts);
    expect(r.tags).toEqual(["books"]);
    expect(r.payee).toBe("Amazon");
    expect(r.date).toBe("2026-03-09");
  });
  it("uses description as payee when no @payee", () => {
    const r = parseQuickAdd("12k rent", opts);
    expect(r.description).toBe("rent");
    expect(r.payee).toBe("rent");
  });
  it("does not treat an email address as a payee", () => {
    const r = parseQuickAdd("email me@example.com 5", opts);
    expect(r.payee).toBe("email me@example.com");
    expect(r.amount).toBe("5");
  });
});

describe("parseQuickAdd type", () => {
  it("marks income words as income", () => {
    expect(parseQuickAdd("salary 12000 on the 25th", opts).type).toBe("income");
    expect(parseQuickAdd("reimbursement 25 GBP refund", opts).type).toBe("income");
  });
  it("marks a leading + as income", () => {
    const r = parseQuickAdd("+500 bonus", opts);
    expect(r.type).toBe("income");
    expect(r.amount).toBe("500");
  });
  it("defaults to expense", () => {
    expect(parseQuickAdd("coffee 15 AED yesterday", opts).type).toBe("expense");
  });
});

describe("parseQuickAdd description and confidence", () => {
  it("collapses whitespace in description", () => {
    expect(parseQuickAdd("  lots   of   spaces 5 ", opts).description).toBe("lots of spaces");
  });
  it("parses a full sentence", () => {
    const r = parseQuickAdd("coffee 15 AED yesterday", opts);
    expect(r).toMatchObject({
      amount: "15",
      currency: "AED",
      date: "2026-03-09",
      payee: "coffee",
      description: "coffee",
      tags: [],
      type: "expense",
      confidence: 1,
    });
  });
  it("gives low confidence when only a payee is present", () => {
    expect(parseQuickAdd("no numbers here", opts).confidence).toBe(0.2);
  });
});

describe("parseQuickAdd edge cases", () => {
  it("handles empty string", () => {
    const r = parseQuickAdd("", opts);
    expect(r.amount).toBeUndefined();
    expect(r.payee).toBeUndefined();
    expect(r.description).toBe("");
    expect(r.tags).toEqual([]);
    expect(r.type).toBe("expense");
    expect(r.confidence).toBe(0);
  });
  it("never throws on non-string input", () => {
    expect(() => parseQuickAdd(undefined as unknown as string, opts)).not.toThrow();
    expect(parseQuickAdd(undefined as unknown as string, opts).description).toBe("");
  });
});
