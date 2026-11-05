import { describe, expect, it } from "vitest";
import { convert, format, fromMinor, toMinor } from "@/lib/money";

describe("toMinor / fromMinor", () => {
  it("converts 2-decimal currencies", () => {
    expect(toMinor("12.34", 2)).toBe(1234n);
    expect(fromMinor(1234n, 2)).toBe("12.34");
    expect(fromMinor(5n, 2)).toBe("0.05");
    expect(fromMinor(-5n, 2)).toBe("-0.05");
  });
  it("handles JPY (0 decimals)", () => {
    expect(toMinor("1500", 0)).toBe(1500n);
    expect(fromMinor(1500n, 0)).toBe("1500");
    expect(toMinor("1500.5", 0)).toBe(1500n); // half-even
    expect(toMinor("1501.5", 0)).toBe(1502n);
  });
  it("handles BHD (3 decimals)", () => {
    expect(toMinor("1.234", 3)).toBe(1234n);
    expect(fromMinor(1n, 3)).toBe("0.001");
  });
  it("rounds half-even at the minor unit", () => {
    expect(toMinor("0.125", 2)).toBe(12n);
    expect(toMinor("0.135", 2)).toBe(14n);
    expect(toMinor("-0.125", 2)).toBe(-12n);
    expect(toMinor("-0.135", 2)).toBe(-14n);
  });
  it("is exact for values floats get wrong", () => {
    expect(toMinor("0.1", 2) + toMinor("0.2", 2)).toBe(30n);
    expect(toMinor("1.005", 2)).toBe(100n); // exactly half -> even
  });
  it("handles large values without precision loss", () => {
    expect(fromMinor(9007199254740993123n, 2)).toBe("90071992547409931.23");
    expect(toMinor("90071992547409931.23", 2)).toBe(9007199254740993123n);
  });
  it("rejects non-finite and bad decimals", () => {
    expect(() => toMinor("abc", 2)).toThrow();
    expect(() => toMinor("1", -1)).toThrow(RangeError);
  });
});

describe("convert", () => {
  it("AED to USD", () => {
    // 100.00 AED * 0.2723 = 27.23 USD
    expect(convert(10000n, 2, 2, "0.2723")).toBe(2723n);
  });
  it("rounds half-even on the result", () => {
    // 0.50 * 0.5 = 0.25 -> 0.25 ; 0.05 * 0.5 = 0.025 -> 0.02 (even)
    expect(convert(5n, 2, 2, "0.5")).toBe(2n);
    // 0.15 * 0.5 = 0.075 -> 0.08 (even)
    expect(convert(15n, 2, 2, "0.5")).toBe(8n);
  });
  it("converts across decimals: USD to JPY", () => {
    // 10.00 USD * 149.5 = 1495 JPY
    expect(convert(1000n, 2, 0, "149.5")).toBe(1495n);
    // 0.01 USD * 149.5 = 1.495 -> 1
    expect(convert(1n, 2, 0, "149.5")).toBe(1n);
  });
  it("converts across decimals: BHD to USD and back", () => {
    // 1.000 BHD * 2.6596 = 2.66 USD (2.6596 -> 2.66)
    expect(convert(1000n, 3, 2, "2.6596")).toBe(266n);
    // 266 cents * (1/2.6596) ~ 1.000 BHD
    expect(convert(266n, 2, 3, "0.376")).toBe(1000n);
  });
  it("keeps sign", () => {
    expect(convert(-10000n, 2, 2, "0.2723")).toBe(-2723n);
    expect(convert(-5n, 2, 2, "0.5")).toBe(-2n);
  });
  it("rejects bad rates", () => {
    expect(() => convert(1n, 2, 2, "-1")).toThrow(RangeError);
    expect(() => convert(1n, 2, 2, "x")).toThrow();
  });
});

describe("format", () => {
  it("formats per currency decimals", () => {
    expect(format(1234567n, { code: "USD", decimals: 2 })).toBe("$12,345.67");
    expect(format(1500n, { code: "JPY", decimals: 0 })).toBe("¥1,500");
    expect(format(1234n, { code: "BHD", decimals: 3 })).toMatch(/1\.234/);
  });
  it("formats negatives and bigints", () => {
    expect(format(-50n, { code: "USD", decimals: 2 })).toBe("-$0.50");
    expect(format(9007199254740993123n, { code: "USD", decimals: 2 })).toBe("$90,071,992,547,409,931.23");
  });
});
