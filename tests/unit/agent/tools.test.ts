import { describe, expect, it } from "vitest";
import { MAX_ITEMS, TOOL_REGISTRY, bound, redact, toolInputSchema, wrapResult } from "@/server/agent/tools";

describe("tool registry", () => {
  it("exposes only the curated tools, no secret or provider tools", () => {
    const names = TOOL_REGISTRY.map((t) => t.name);
    for (const n of ["listTransactions", "createTransaction", "bulkUpdate", "useTemplate", "createRecurring", "discardDraft"]) expect(names).toContain(n);
    expect(names.some((n) => /token|provider|secret|backup|password/i.test(n))).toBe(false);
    expect(TOOL_REGISTRY.length).toBe(33);
  });
  it("every write tool requires a rationale, reads do not", async () => {
    for (const t of TOOL_REGISTRY) {
      const s = toolInputSchema(t);
      const json = s.jsonSchema as { required?: string[]; properties: Record<string, unknown> };
      expect(Boolean(json.properties.rationale)).toBe(t.write);
      expect((json.required ?? []).includes("rationale")).toBe(t.write);
    }
  });
  it("rejects a write without rationale", async () => {
    const t = TOOL_REGISTRY.find((x) => x.name === "deleteTransaction")!;
    const s = toolInputSchema(t);
    const id = "0191a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const bad = await s.validate!({ id });
    expect(bad.success).toBe(false);
    const ok = await s.validate!({ id, rationale: "cleanup duplicate" });
    expect(ok.success).toBe(true);
  });
});

describe("bounding and redaction", () => {
  it("truncates lists to 50 and stringifies bigint", () => {
    const out = bound({ rows: Array.from({ length: 120 }, (_, i) => ({ i, amt: BigInt(i) })) }) as { rows: { items: unknown[]; truncated: boolean; total: number } };
    expect(out.rows.items).toHaveLength(MAX_ITEMS);
    expect(out.rows.truncated).toBe(true);
    expect(out.rows.total).toBe(120);
    expect((out.rows.items[3] as { amt: string }).amt).toBe("3");
  });
  it("redacts secret-looking keys", () => {
    expect(redact({ apiKey: "sk-1", nested: { tokenHash: "x", name: "ok" } })).toEqual({ apiKey: "[redacted]", nested: { tokenHash: "[redacted]", name: "ok" } });
  });
  it("wraps untrusted results", () => {
    const t = TOOL_REGISTRY.find((x) => x.name === "listPayees")!;
    expect(wrapResult(t, [{ name: "x" }])).toEqual({ untrusted: true, data: [{ name: "x" }] });
    const n = TOOL_REGISTRY.find((x) => x.name === "netWorth")!;
    expect(wrapResult(n, { a: 1 })).toEqual({ a: 1 });
  });
});
