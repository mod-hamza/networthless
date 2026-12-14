import { describe, expect, it } from "vitest";
import { MODEL_PRESETS, NoProviderError, decodeSecret, encodeSecret, getModel, providerSettingsSchema } from "@/server/ai/registry";
import { ValidationError } from "@/server/errors";

describe("providerSettingsSchema", () => {
  it("accepts any free-text model id", () => {
    const r = providerSettingsSchema.safeParse({ kind: "anthropic", model: "my-custom-model-v9" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.egress).toBe("minimal");
  });
  it("requires baseURL for openai_compatible", () => {
    expect(providerSettingsSchema.safeParse({ kind: "openai_compatible", model: "llama3.1" }).success).toBe(false);
    expect(providerSettingsSchema.safeParse({ kind: "openai_compatible", model: "llama3.1", baseURL: "http://localhost:11434/v1" }).success).toBe(true);
  });
  it("rejects unknown kinds and empty model", () => {
    expect(providerSettingsSchema.safeParse({ kind: "bing", model: "x" }).success).toBe(false);
    expect(providerSettingsSchema.safeParse({ kind: "openai", model: "  " }).success).toBe(false);
  });
  it("has presets for every kind", () => {
    for (const k of ["anthropic", "openai", "google", "openrouter", "openai_compatible"] as const) expect(MODEL_PRESETS[k].length).toBeGreaterThan(0);
    expect(MODEL_PRESETS.anthropic).toContain("claude-sonnet-5-5");
  });
});

describe("secret blob", () => {
  it("round-trips and binds to household and purpose", () => {
    const blob = encodeSecret("h1", "agent", { apiKey: "sk-secret-123", egress: "standard", allowPrivate: true });
    expect(blob.toString("latin1")).not.toContain("sk-secret-123");
    expect(decodeSecret("h1", "agent", blob)).toMatchObject({ apiKey: "sk-secret-123", egress: "standard", allowPrivate: true });
    expect(() => decodeSecret("h2", "agent", blob)).toThrow();
    expect(() => decodeSecret("h1", "ocr", blob)).toThrow();
  });
  it("defaults to minimal egress with no blob", () => {
    expect(decodeSecret("h1", "agent", null)).toEqual({ egress: "minimal", allowPrivate: false });
  });
});

describe("NoProviderError", () => {
  it("has the documented message", async () => {
    const e = new NoProviderError("categorization");
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.message).toBe("No provider configured for categorization");
    await expect(getModel("h1", "stt")).rejects.toThrow("No provider configured for stt");
  });
});
