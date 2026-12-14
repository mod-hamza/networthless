import { describe, expect, it } from "vitest";
import { normalizeAmount, parseReceiptText } from "@/server/ai/ocr";

describe("normalizeAmount", () => {
  it.each([
    ["1,234.50", "1234.50"],
    ["1.234,50", "1234.50"],
    ["12,5", "12.50"],
    ["45", "45.00"],
    ["1,234", "1234.00"],
  ])("%s", (raw, out) => expect(normalizeAmount(raw)).toBe(out));
});

describe("parseReceiptText", () => {
  it("extracts merchant, date, total and currency", () => {
    const r = parseReceiptText(
      ["SPINNEYS DUBAI MALL", "Tax Invoice", "Date: 04/03/2026", "Milk        12.00", "Subtotal    45.00", "VAT 5%       2.25", "TOTAL AED   47.25"].join("\n"),
    );
    expect(r.merchant).toBe("SPINNEYS DUBAI MALL");
    expect(r.date).toBe("2026-03-04");
    expect(r.total).toBe("47.25");
    expect(r.currency).toBe("AED");
    expect(r.confidence).toBeGreaterThan(0.6);
  });
  it("handles month-name dates, invalid dates, and falls back to the largest amount", () => {
    expect(parseReceiptText("Cafe Nero\n12 Jan 2026\nlatte 4.50\nmuffin 3.20\n7.70").date).toBe("2026-01-12");
    expect(parseReceiptText("Cafe\n2026-02-30\n9.99").date).toBeNull();
    expect(parseReceiptText("Cafe Nero\nlatte 4.50\nmuffin 3.20\n7.70").total).toBe("7.70");
  });
  it("returns nulls and zero confidence for junk", () => {
    const r = parseReceiptText("???");
    expect(r).toMatchObject({ merchant: null, date: null, total: null });
    expect(r.confidence).toBe(0);
  });
});
