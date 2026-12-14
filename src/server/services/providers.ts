import { generateText } from "ai";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { llmProviderConfig, providerConfig, LLM_KINDS } from "@/db/schema/agent";
import { EGRESS_LEVELS } from "@/server/ai/egress";
import { modelId, resolveModel } from "@/server/ai/llm";
import {
  AI_PURPOSES,
  STT_KINDS,
  decodeSecret,
  encodeSecret,
  loadConfig,
  providerSettingsSchema,
  type AiPurpose,
  type SecretBlob,
} from "@/server/ai/registry";
import { DEFAULT_STT_BASE_URL } from "@/server/ai/stt";
import { capStatus, recordUsage, type CapStatus } from "@/server/ai/usage";
import { requireStepUp } from "../auth/step-up";
import type { Context } from "../context";
import { agentSettings } from "@/db/schema/agent";
import { ForbiddenError, ValidationError } from "../errors";
import { assertSafeUrl } from "../notify/ssrf";
import { defineService } from "../service";

export const OCR_LOCAL_KIND = "tesseract";

export type ProviderView = {
  purpose: AiPurpose;
  configured: boolean;
  kind: string | null;
  model: string | null;
  baseURL: string | null;
  egress: (typeof EGRESS_LEVELS)[number];
  allowPrivate: boolean;
  /** True when a key is stored. The key itself is never returned. */
  keySet: boolean;
  enabled: boolean;
};

function assertAdmin(ctx: Context) {
  if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError("Only owners and admins can manage AI providers");
}

const purposeSchema = z.enum(AI_PURPOSES);

function emptyView(purpose: AiPurpose): ProviderView {
  return { purpose, configured: false, kind: null, model: null, baseURL: null, egress: "minimal", allowPrivate: false, keySet: false, enabled: false };
}

type Stored = { rowId: string; table: "llm" | "provider"; kind: string; model: string; blob: SecretBlob; baseURL: string | undefined; enabled: boolean };

async function loadStored(tx: Tx, householdId: string, purpose: AiPurpose): Promise<Stored | null> {
  if (purpose === "ocr" || purpose === "stt") {
    const [p] = await tx
      .select()
      .from(providerConfig)
      .where(and(eq(providerConfig.householdId, householdId), eq(providerConfig.purpose, purpose)));
    if (p) {
      const blob = decodeSecret(householdId, purpose, p.encryptedConfig);
      return { rowId: p.id, table: "provider", kind: p.kind, model: p.model ?? "", blob, baseURL: blob.baseURL, enabled: p.enabled };
    }
    if (purpose === "stt") return null;
  }
  const [l] = await tx
    .select()
    .from(llmProviderConfig)
    .where(and(eq(llmProviderConfig.householdId, householdId), eq(llmProviderConfig.purpose, purpose as "agent" | "categorization" | "ocr")));
  if (!l) return null;
  const blob = decodeSecret(householdId, purpose, l.encryptedApiKey);
  return { rowId: l.id, table: "llm", kind: l.kind, model: l.model, blob, baseURL: l.baseUrl ?? undefined, enabled: l.enabled };
}

function toView(purpose: AiPurpose, s: Stored | null): ProviderView {
  if (!s) return emptyView(purpose);
  return {
    purpose,
    configured: true,
    kind: s.kind,
    model: s.model,
    baseURL: s.baseURL ?? null,
    egress: s.blob.egress,
    allowPrivate: s.blob.allowPrivate,
    keySet: Boolean(s.blob.apiKey),
    enabled: s.enabled,
  };
}

/* --------------------------------- upsert --------------------------------- */

const upsertInput = z.object({
  purpose: purposeSchema,
  kind: z.string().trim().min(1).max(40),
  model: z.string().trim().max(200).default(""),
  /** Write-only. Omit or leave empty to keep the stored key. */
  apiKey: z.string().max(2000).optional(),
  clearKey: z.boolean().default(false),
  baseURL: z.string().trim().max(500).optional(),
  egress: z.enum(EGRESS_LEVELS).default("minimal"),
  allowPrivate: z.boolean().default(false),
});

export const upsertProvider = defineService({
  name: "provider.upsert",
  action: "provider.write",
  write: true,
  input: upsertInput,
  async handler(ctx, input, tx, { record }) {
    assertAdmin(ctx);
    const { purpose } = input;
    const isLocalOcr = purpose === "ocr" && input.kind === OCR_LOCAL_KIND;
    const isStt = purpose === "stt";

    if (isStt) {
      if (!(STT_KINDS as readonly string[]).includes(input.kind)) throw new ValidationError("Voice supports OpenAI or OpenAI-compatible endpoints");
      if (!input.model) throw new ValidationError("Model is required");
      if (input.kind === "openai_compatible" && !input.baseURL) throw new ValidationError("Base URL is required for OpenAI-compatible providers");
    } else if (!isLocalOcr) {
      if (!(LLM_KINDS as readonly string[]).includes(input.kind)) throw new ValidationError("Unknown provider kind");
      const parsed = providerSettingsSchema.safeParse({
        kind: input.kind,
        model: input.model,
        baseURL: input.baseURL,
        egress: input.egress,
        allowPrivate: input.allowPrivate,
      });
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid provider settings");
    }

    const baseURL = input.kind === "openai" || isLocalOcr ? undefined : input.baseURL || undefined;
    if (baseURL) await assertSafeUrl(baseURL, { allowPrivate: input.allowPrivate });

    const prev = await loadStored(tx, ctx.householdId, purpose);
    // Anything that could send a stored key somewhere new needs a fresh password check.
    const sensitive =
      Boolean(input.apiKey) ||
      input.clearKey ||
      (prev !== null && (prev.kind !== input.kind || (prev.baseURL ?? undefined) !== baseURL || (input.allowPrivate && !prev.blob.allowPrivate)));
    if (sensitive) requireStepUp(ctx);

    const apiKey = input.clearKey || isLocalOcr ? undefined : input.apiKey ? input.apiKey : prev?.blob.apiKey;
    const blob: SecretBlob = { apiKey, egress: input.egress, allowPrivate: input.allowPrivate };
    if (isStt) blob.baseURL = baseURL;

    const now = new Date();
    let rowId = "";
    if (isStt || isLocalOcr) {
      const values = {
        householdId: ctx.householdId,
        purpose,
        kind: input.kind,
        model: isLocalOcr ? null : input.model,
        encryptedConfig: encodeSecret(ctx.householdId, purpose, blob),
        enabled: true,
        updatedAt: now,
      };
      const [saved] = await tx
        .insert(providerConfig)
        .values(values)
        .onConflictDoUpdate({ target: [providerConfig.householdId, providerConfig.purpose], set: values })
        .returning({ id: providerConfig.id });
      rowId = saved.id;
      if (purpose === "ocr") {
        await tx.delete(llmProviderConfig).where(and(eq(llmProviderConfig.householdId, ctx.householdId), eq(llmProviderConfig.purpose, "ocr")));
      }
    } else {
      const llmPurpose = purpose as "agent" | "categorization" | "ocr";
      const values = {
        householdId: ctx.householdId,
        purpose: llmPurpose,
        kind: input.kind as (typeof LLM_KINDS)[number],
        model: input.model,
        baseUrl: baseURL ?? null,
        encryptedApiKey: encodeSecret(ctx.householdId, purpose, blob),
        enabled: true,
        allowEgress: true,
        updatedAt: now,
      };
      const [saved] = await tx
        .insert(llmProviderConfig)
        .values(values)
        .onConflictDoUpdate({ target: [llmProviderConfig.householdId, llmProviderConfig.purpose], set: values })
        .returning({ id: llmProviderConfig.id });
      rowId = saved.id;
      if (purpose === "ocr") {
        await tx.delete(providerConfig).where(and(eq(providerConfig.householdId, ctx.householdId), eq(providerConfig.purpose, "ocr")));
      }
    }

    const view = toView(purpose, {
      rowId,
      table: isStt || isLocalOcr ? "provider" : "llm",
      kind: input.kind,
      model: isLocalOcr ? "" : input.model,
      blob,
      baseURL,
      enabled: true,
    });
    await record("provider", rowId, prev ? "update" : "create", prev ? toView(purpose, prev) : null, view);
    return view;
  },
});

/* ---------------------------------- read ---------------------------------- */

export const listProviders = defineService({
  name: "provider.list",
  action: "read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx): Promise<ProviderView[]> {
    assertAdmin(ctx);
    const out: ProviderView[] = [];
    for (const p of AI_PURPOSES) out.push(toView(p, await loadStored(tx, ctx.householdId, p)));
    return out;
  },
});

export type SpendView = CapStatus;

export const getSpend = defineService({
  name: "provider.spend",
  action: "read",
  write: false,
  input: z.object({}),
  async handler(ctx): Promise<SpendView> {
    return capStatus(ctx.householdId);
  },
});

/* --------------------------------- delete --------------------------------- */

export const deleteProvider = defineService({
  name: "provider.delete",
  action: "provider.write",
  write: true,
  input: z.object({ purpose: purposeSchema }),
  async handler(ctx, input, tx, { record }) {
    assertAdmin(ctx);
    const prev = await loadStored(tx, ctx.householdId, input.purpose);
    if (!prev) return { deleted: false };
    requireStepUp(ctx);
    if (input.purpose === "ocr" || input.purpose === "stt") {
      await tx.delete(providerConfig).where(and(eq(providerConfig.householdId, ctx.householdId), eq(providerConfig.purpose, input.purpose)));
    }
    if (input.purpose !== "stt") {
      await tx
        .delete(llmProviderConfig)
        .where(and(eq(llmProviderConfig.householdId, ctx.householdId), eq(llmProviderConfig.purpose, input.purpose as "agent" | "categorization" | "ocr")));
    }
    await record("provider", prev.rowId, "delete", toView(input.purpose, prev), null);
    return { deleted: true };
  },
});

/* ----------------------------------- cap ---------------------------------- */

export const setMonthlyCap = defineService({
  name: "provider.setCap",
  action: "provider.write",
  write: true,
  input: z.object({ capCents: z.number().int().min(0).max(10_000_000) }),
  async handler(ctx, input, tx, { record }) {
    assertAdmin(ctx);
    const [prev] = await tx.select().from(agentSettings).where(eq(agentSettings.householdId, ctx.householdId));
    const [row] = await tx
      .insert(agentSettings)
      .values({ householdId: ctx.householdId, monthlyCapCents: input.capCents })
      .onConflictDoUpdate({ target: agentSettings.householdId, set: { monthlyCapCents: input.capCents, updatedAt: new Date() } })
      .returning({ id: agentSettings.id, cap: agentSettings.monthlyCapCents });
    await record("agent_settings", row.id, prev ? "update" : "create", prev ? { monthlyCapCents: prev.monthlyCapCents } : null, { monthlyCapCents: row.cap });
    return { capCents: row.cap };
  },
});

/* ----------------------------------- test ---------------------------------- */

export type TestResult = { ok: boolean; latencyMs: number; error?: string };

function scrub(msg: string, secret?: string): string {
  const s = secret && secret.length >= 6 ? msg.split(secret).join("***") : msg;
  return s.slice(0, 300);
}

/** Tiny live call against the saved config. Always resolves; failures are reported in the result. */
export const testProvider = defineService({
  name: "provider.test",
  action: "provider.write",
  write: false,
  input: z.object({ purpose: purposeSchema }),
  async handler(ctx, input): Promise<TestResult> {
    assertAdmin(ctx);
    const cfg = await loadConfig(ctx.householdId, input.purpose);
    const started = Date.now();
    const done = (ok: boolean, error?: string): TestResult => ({ ok, latencyMs: Date.now() - started, error });
    try {
      if (input.purpose === "stt") {
        const stt = cfg;
        if (!stt) throw new ValidationError("No provider configured for stt");
        const base = stt.kind === "openai" ? DEFAULT_STT_BASE_URL : (stt.baseURL ?? "");
        const url = await assertSafeUrl(`${base.replace(/\/+$/, "")}/models`, { allowPrivate: stt.allowPrivate });
        const res = await fetch(url, {
          headers: stt.apiKey ? { Authorization: `Bearer ${stt.apiKey}` } : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 401 || res.status === 403) throw new ValidationError("The endpoint rejected the API key");
        if (res.status >= 500) throw new ValidationError(`Endpoint error (HTTP ${res.status})`);
        return done(true);
      }
      if (cfg?.kind === OCR_LOCAL_KIND) return done(true);
      const model = await resolveModel(ctx.householdId, input.purpose);
      const r = await generateText({ model, prompt: "Reply with the single word: ok", maxOutputTokens: 16, maxRetries: 0, abortSignal: AbortSignal.timeout(30_000) });
      await recordUsage({
        householdId: ctx.householdId,
        model: modelId(model),
        inputTokens: r.usage.inputTokens ?? 0,
        outputTokens: r.usage.outputTokens ?? 0,
      });
      return done(true);
    } catch (e) {
      return done(false, scrub(e instanceof Error ? e.message : "Unknown error", cfg?.apiKey));
    }
  },
});
