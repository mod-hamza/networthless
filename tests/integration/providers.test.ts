import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { PASSWORD, db, makeUser } from "./helpers";
import { llmProviderConfig, providerConfig } from "@/db/schema/agent";
import { notification } from "@/db/schema/notifications";
import { decryptJson } from "@/lib/crypto";
import { setTestModel, generateStructured } from "@/server/ai/llm";
import { NoProviderError, getModel, loadConfig, secretAad } from "@/server/ai/registry";
import { assertUnderCap, capStatus, recordUsage } from "@/server/ai/usage";
import { stepUp } from "@/server/auth/step-up";
import type { Context } from "@/server/context";
import { ForbiddenError, RateLimitedError, ValidationError } from "@/server/errors";
import { deleteProvider, getSpend, listProviders, setMonthlyCap, testProvider, upsertProvider } from "@/server/services/providers";
import { z } from "zod";
import { mockJsonModel } from "../unit/ai/mock";

const KEY = "sk-test-key-0123456789abcdef";

async function owner() {
  const u = await makeUser();
  await stepUp(u.ctx, { password: PASSWORD });
  return u.ctx;
}

const anthropic = { purpose: "agent" as const, kind: "anthropic", model: "claude-haiku-5-5", apiKey: KEY };

afterEach(() => setTestModel(null));

describe("providers service", () => {
  it("requires step-up to set a key", async () => {
    const u = await makeUser();
    await expect(upsertProvider(u.ctx, anthropic)).rejects.toMatchObject({ code: "step_up_required" });
    await stepUp(u.ctx, { password: PASSWORD });
    const v = await upsertProvider(u.ctx, anthropic);
    expect(v.keySet).toBe(true);
  });

  it("never returns the key and stores it encrypted", async () => {
    const ctx = await owner();
    const saved = await upsertProvider(ctx, { ...anthropic, egress: "standard" });
    const list = await listProviders(ctx, {});
    const agent = list.find((p) => p.purpose === "agent")!;
    expect(agent).toMatchObject({ configured: true, kind: "anthropic", model: "claude-haiku-5-5", keySet: true, egress: "standard" });
    expect(list.find((p) => p.purpose === "categorization")).toMatchObject({ configured: false, keySet: false });
    expect(JSON.stringify([saved, list])).not.toContain(KEY);

    const [row] = await db.select().from(llmProviderConfig).where(eq(llmProviderConfig.householdId, ctx.householdId));
    expect(Buffer.from(row.encryptedApiKey!).includes(Buffer.from(KEY))).toBe(false);
    expect(row.baseUrl).toBeNull();
    const blob = decryptJson<{ apiKey: string }>(row.encryptedApiKey!, secretAad(ctx.householdId, "agent"));
    expect(blob.apiKey).toBe(KEY);
    expect((await loadConfig(ctx.householdId, "agent"))?.apiKey).toBe(KEY);
  });

  it("keeps the stored key on later edits and needs no step-up for them", async () => {
    const u = await makeUser();
    await stepUp(u.ctx, { password: PASSWORD });
    await upsertProvider(u.ctx, anthropic);
    // Simulate an expired step-up by using a context without a session.
    const noStep = { ...u.ctx, sessionId: "expired-session" } as Context;
    const v = await upsertProvider(noStep, { purpose: "agent", kind: "anthropic", model: "claude-sonnet-5-5", egress: "full" });
    expect(v).toMatchObject({ keySet: true, model: "claude-sonnet-5-5", egress: "full" });
    expect((await loadConfig(u.ctx.householdId, "agent"))?.apiKey).toBe(KEY);
    // Pointing the stored key at a different endpoint does need it.
    await expect(
      upsertProvider(noStep, { purpose: "agent", kind: "openai_compatible", model: "x", baseURL: "https://example.com/v1" }),
    ).rejects.toMatchObject({ code: "step_up_required" });
  });

  it("validates kind, baseURL and SSRF", async () => {
    const ctx = await owner();
    await expect(upsertProvider(ctx, { purpose: "agent", kind: "nope", model: "m" })).rejects.toBeInstanceOf(ValidationError);
    await expect(upsertProvider(ctx, { purpose: "agent", kind: "openai_compatible", model: "m" })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      upsertProvider(ctx, { purpose: "agent", kind: "openai_compatible", model: "m", baseURL: "http://127.0.0.1:11434/v1" }),
    ).rejects.toBeInstanceOf(ValidationError);
    const ok = await upsertProvider(ctx, {
      purpose: "agent",
      kind: "openai_compatible",
      model: "llama3.1",
      baseURL: "http://127.0.0.1:11434/v1",
      allowPrivate: true,
    });
    expect(ok).toMatchObject({ baseURL: "http://127.0.0.1:11434/v1", allowPrivate: true, keySet: false });
    await expect(upsertProvider(ctx, { purpose: "agent", kind: "nope", model: "m" })).rejects.toThrow();
    await expect(upsertProvider(ctx, { purpose: "stt", kind: "anthropic", model: "m" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("stores voice and local OCR in provider_config", async () => {
    const ctx = await owner();
    await upsertProvider(ctx, { purpose: "stt", kind: "openai_compatible", model: "whisper-1", baseURL: "http://localhost:8000/v1", allowPrivate: true, apiKey: KEY });
    await upsertProvider(ctx, { purpose: "ocr", kind: "tesseract", model: "" });
    const rows = await db.select().from(providerConfig).where(eq(providerConfig.householdId, ctx.householdId));
    expect(rows.map((r) => r.purpose).sort()).toEqual(["ocr", "stt"]);
    expect(rows.every((r) => !Buffer.from(r.encryptedConfig!).includes(Buffer.from(KEY)))).toBe(true);
    const cfg = await loadConfig(ctx.householdId, "stt");
    expect(cfg).toMatchObject({ kind: "openai_compatible", baseURL: "http://localhost:8000/v1", apiKey: KEY });
    // Switching OCR to a vision LLM replaces the local row.
    await upsertProvider(ctx, { purpose: "ocr", kind: "openai", model: "gpt-5-mini", apiKey: KEY });
    const after = await db.select().from(providerConfig).where(and(eq(providerConfig.householdId, ctx.householdId), eq(providerConfig.purpose, "ocr")));
    expect(after).toHaveLength(0);
    expect((await loadConfig(ctx.householdId, "ocr"))?.kind).toBe("openai");
  });

  it("deleteProvider removes the config and getModel then reports it", async () => {
    const ctx = await owner();
    await upsertProvider(ctx, anthropic);
    expect(await getModel(ctx.householdId, "agent")).toBeTruthy();
    expect(await deleteProvider(ctx, { purpose: "agent" })).toEqual({ deleted: true });
    await expect(getModel(ctx.householdId, "agent")).rejects.toBeInstanceOf(NoProviderError);
    await expect(getModel(ctx.householdId, "agent")).rejects.toThrow("No provider configured for agent");
    expect(await deleteProvider(ctx, { purpose: "agent" })).toEqual({ deleted: false });
  });

  it("is owner/admin only", async () => {
    const ctx = await owner();
    const viewer = { ...ctx, role: "viewer" } as Context;
    const member = { ...ctx, role: "member" } as Context;
    await expect(upsertProvider(viewer, anthropic)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(upsertProvider(member, anthropic)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listProviders(member, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setMonthlyCap(member, { capCents: 5 })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("tenant isolation: B cannot see, use, or delete A's provider", async () => {
    const a = await owner();
    const b = await owner();
    await upsertProvider(a, anthropic);
    const listB = await listProviders(b, {});
    expect(listB.every((p) => !p.configured)).toBe(true);
    await expect(getModel(b.householdId, "agent")).rejects.toBeInstanceOf(NoProviderError);
    expect(await deleteProvider(b, { purpose: "agent" })).toEqual({ deleted: false });
    expect((await loadConfig(a.householdId, "agent"))?.apiKey).toBe(KEY);
    // A's blob is bound to A's household: it does not decrypt under B's aad.
    const [row] = await db.select().from(llmProviderConfig).where(eq(llmProviderConfig.householdId, a.householdId));
    expect(() => decryptJson(row.encryptedApiKey!, secretAad(b.householdId, "agent"))).toThrow();
  });
});

describe("test button", () => {
  it("reports latency on success and a scrubbed error on failure", async () => {
    const ctx = await owner();
    await upsertProvider(ctx, anthropic);
    setTestModel(mockJsonModel("ok", { input: 5, output: 1 }));
    const ok = await testProvider(ctx, { purpose: "agent" });
    expect(ok.ok).toBe(true);
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);

    setTestModel(null);
    await upsertProvider(ctx, { purpose: "categorization", kind: "openai_compatible", model: "m", baseURL: "http://127.0.0.1:9/v1", allowPrivate: true });
    // Nothing listens on port 9: connection fails, test reports it instead of throwing.
    const bad = await testProvider(ctx, { purpose: "categorization" });
    expect(bad.ok).toBe(false);
    expect(typeof bad.error).toBe("string");
    expect(bad.error).not.toContain(KEY);
    expect((await testProvider(ctx, { purpose: "stt" })).ok).toBe(false);
  });
});

describe("spend cap", () => {
  it("blocks calls at the cap and records usage", async () => {
    const ctx = await owner();
    setTestModel(mockJsonModel({ answer: "hi" }, { input: 100, output: 10 }, "claude-opus-5-5"));
    const schema = z.object({ answer: z.string() });
    const first = await generateStructured({ householdId: ctx.householdId, purpose: "agent", schema, system: "s", prompt: "p" });
    expect(first.object.answer).toBe("hi");
    const s1 = await capStatus(ctx.householdId);
    expect(s1.inputTokens).toBe(100);
    expect(s1.outputTokens).toBe(10);
    expect(s1.usedCents).toBeGreaterThan(0);

    await setMonthlyCap(ctx, { capCents: 50 });
    await assertUnderCap(ctx.householdId);
    await recordUsage({ householdId: ctx.householdId, model: "claude-opus-5-5", inputTokens: 100_000 }); // $1.50
    await expect(assertUnderCap(ctx.householdId)).rejects.toBeInstanceOf(RateLimitedError);
    await expect(generateStructured({ householdId: ctx.householdId, purpose: "agent", schema, system: "s", prompt: "p" })).rejects.toBeInstanceOf(
      RateLimitedError,
    );
    expect((await getSpend(ctx, {})).overCap).toBe(true);

    await setMonthlyCap(ctx, { capCents: 100_000 });
    await expect(assertUnderCap(ctx.householdId)).resolves.toBeUndefined();
  });

  it("unknown models cost nothing", async () => {
    const ctx = await owner();
    await recordUsage({ householdId: ctx.householdId, model: "llama3.1", inputTokens: 1_000_000, outputTokens: 1_000_000 });
    const s = await capStatus(ctx.householdId);
    expect(s.usedCents).toBe(0);
    expect(s.inputTokens).toBe(1_000_000);
  });

  it("warns once at 80%", async () => {
    const ctx = await owner();
    await setMonthlyCap(ctx, { capCents: 100 });
    const warns = () =>
      db
        .select()
        .from(notification)
        .where(and(eq(notification.householdId, ctx.householdId), eq(notification.event, "budget_threshold")));
    await recordUsage({ householdId: ctx.householdId, model: "claude-opus-5-5", inputTokens: 20_000 }); // 30 cents
    expect(await warns()).toHaveLength(0);
    await recordUsage({ householdId: ctx.householdId, model: "claude-opus-5-5", inputTokens: 40_000 }); // 90 total
    const status = await capStatus(ctx.householdId);
    expect(status.warn).toBe(true);
    expect(status.overCap).toBe(false);
    expect(await warns()).toHaveLength(1);
    await recordUsage({ householdId: ctx.householdId, model: "claude-opus-5-5", inputTokens: 1_000 });
    expect(await warns()).toHaveLength(1);
  });

  it("tenant isolation: usage is per household", async () => {
    const a = await owner();
    const b = await owner();
    await recordUsage({ householdId: a.householdId, model: "claude-opus-5-5", inputTokens: 100_000 });
    expect((await capStatus(b.householdId)).usedCents).toBe(0);
    await setMonthlyCap(a, { capCents: 10 });
    expect((await capStatus(b.householdId)).capCents).toBe(1000);
    await expect(assertUnderCap(b.householdId)).resolves.toBeUndefined();
  });
});
