import { describe, expect, it } from "vitest";
import { applyEgress, bucketAmount, DEFAULT_EGRESS } from "@/server/ai/egress";

describe("bucketAmount", () => {
  it("buckets by magnitude and ignores sign", () => {
    expect(bucketAmount(550n)).toBe("under 10");
    expect(bucketAmount(-2500n)).toBe("10 to 50");
    expect(bucketAmount(7500)).toBe("50 to 100");
    expect(bucketAmount("12345")).toBe("100 to 500");
    expect(bucketAmount(99999n)).toBe("500 to 1,000");
    expect(bucketAmount(250000n)).toBe("1,000 to 5,000");
    expect(bucketAmount(900000000n)).toBe("over 5,000");
  });
  it("respects currency decimals", () => {
    expect(bucketAmount(5000n, 0)).toBe("over 5,000");
    expect(bucketAmount(5000n, 3)).toBe("under 10");
  });
});

describe("applyEgress", () => {
  const input = { payee: "Spinneys", rawPayee: "SPINNEYS DXB 1234", amountMinor: -4599n, currency: "AED", date: "2026-03-04", notes: "weekly shop" };
  it("defaults to minimal", () => expect(DEFAULT_EGRESS).toBe("minimal"));
  it("minimal sends payee and amount range only", () => {
    expect(applyEgress("minimal", input)).toEqual({ payee: "Spinneys", amountRange: "10 to 50" });
  });
  it("standard adds date and notes, still no exact amount", () => {
    const out = applyEgress("standard", input);
    expect(out).toEqual({ payee: "Spinneys", amountRange: "10 to 50", date: "2026-03-04", notes: "weekly shop" });
    expect(JSON.stringify(out)).not.toContain("4599");
  });
  it("full adds exact amount, currency and raw text", () => {
    const out = applyEgress("full", input);
    expect(out.amount).toBe("-4599");
    expect(out.currency).toBe("AED");
    expect(out.rawPayee).toBe("SPINNEYS DXB 1234");
  });
  it("falls back to raw payee", () => {
    expect(applyEgress("minimal", { rawPayee: "ACME", amountMinor: 1n }).payee).toBe("ACME");
  });
});
