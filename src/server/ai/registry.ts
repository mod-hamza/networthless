import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { llmProviderConfig, providerConfig, LLM_KINDS, type LlmKind } from "@/db/schema/agent";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { ValidationError } from "../errors";
import { assertSafeUrl } from "../notify/ssrf";
import { DEFAULT_EGRESS, isEgressLevel, type EgressLevel } from "./egress";

import { AI_PURPOSES, type AiPurpose } from "./presets";
export { AI_PURPOSES, type AiPurpose };
export { LLM_KINDS };
export type { LlmKind };

export { KIND_LABELS, MODEL_PRESETS, STT_KINDS, STT_MODEL_PRESETS, type SttKind } from "./presets";

export class NoProviderError extends ValidationError {
  readonly purpose: AiPurpose;
  constructor(purpose: AiPurpose) {
    super(`No provider configured for ${purpose}`);
    this.purpose = purpose;
  }
}

/** Shared validation for provider settings; used by the service and unit tests. */
export const providerSettingsSchema = z
  .object({
    kind: z.enum(LLM_KINDS),
    model: z.string().trim().min(1, "Model is required").max(200),
    baseURL: z.string().trim().max(500).optional(),
    egress: z.enum(["minimal", "standard", "full"]).default(DEFAULT_EGRESS),
    allowPrivate: z.boolean().default(false),
  })
  .superRefine((v, c) => {
    if (v.kind === "openai_compatible" && !v.baseURL) {
      c.addIssue({ code: "custom", path: ["baseURL"], message: "Base URL is required for OpenAI-compatible providers" });
    }
  });
export type ProviderSettings = z.output<typeof providerSettingsSchema>;

/** What lives inside the encrypted blob. Everything the UI must never read back. */
export type SecretBlob = { apiKey?: string; baseURL?: string; egress: EgressLevel; allowPrivate: boolean };

export const secretAad = (householdId: string, purpose: AiPurpose) => `ai:${householdId}:${purpose}`;

export function encodeSecret(householdId: string, purpose: AiPurpose, blob: SecretBlob): Buffer {
  return encryptJson(blob, secretAad(householdId, purpose));
}

export function decodeSecret(householdId: string, purpose: AiPurpose, raw: Buffer | Uint8Array | null): SecretBlob {
  if (!raw) return { egress: DEFAULT_EGRESS, allowPrivate: false };
  const b = decryptJson<Partial<SecretBlob>>(raw, secretAad(householdId, purpose));
  return {
    apiKey: b.apiKey || undefined,
    baseURL: b.baseURL || undefined,
    egress: isEgressLevel(b.egress) ? b.egress : DEFAULT_EGRESS,
    allowPrivate: b.allowPrivate === true,
  };
}

export type ResolvedConfig = {
  purpose: AiPurpose;
  kind: string;
  model: string;
  baseURL?: string;
  apiKey?: string;
  egress: EgressLevel;
  allowPrivate: boolean;
};

/** Decrypted config for a purpose, or null when none (or disabled). Server-only: contains the key. */
export async function loadConfig(householdId: string, purpose: AiPurpose): Promise<ResolvedConfig | null> {
  if (purpose === "stt" || purpose === "ocr") {
    const [row] = await db
      .select()
      .from(providerConfig)
      .where(and(eq(providerConfig.householdId, householdId), eq(providerConfig.purpose, purpose)));
    if (row && row.enabled) {
      const s = decodeSecret(householdId, purpose, row.encryptedConfig);
      return { purpose, kind: row.kind, model: row.model ?? "", baseURL: s.baseURL, apiKey: s.apiKey, egress: s.egress, allowPrivate: s.allowPrivate };
    }
    if (purpose === "stt") return null;
  }
  const [row] = await db
    .select()
    .from(llmProviderConfig)
    .where(and(eq(llmProviderConfig.householdId, householdId), eq(llmProviderConfig.purpose, purpose as "agent" | "categorization" | "ocr")));
  if (!row || !row.enabled) return null;
  const s = decodeSecret(householdId, purpose, row.encryptedApiKey);
  return {
    purpose,
    kind: row.kind,
    model: row.model,
    baseURL: row.baseUrl ?? s.baseURL,
    apiKey: s.apiKey,
    egress: s.egress,
    allowPrivate: s.allowPrivate,
  };
}

/** No redirects: a redirect could point inward past the SSRF check. */
const noRedirectFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });

export async function buildModel(cfg: ResolvedConfig): Promise<LanguageModel> {
  const kind = cfg.kind as LlmKind;
  switch (kind) {
    case "anthropic":
      return createAnthropic({ apiKey: cfg.apiKey })(cfg.model);
    case "openai":
      return createOpenAI({ apiKey: cfg.apiKey }).chat(cfg.model);
    case "google":
      return createGoogleGenerativeAI({ apiKey: cfg.apiKey })(cfg.model);
    case "openrouter":
      return createOpenRouter({ apiKey: cfg.apiKey }).chat(cfg.model);
    case "openai_compatible": {
      if (!cfg.baseURL) throw new ValidationError("Base URL is required for OpenAI-compatible providers");
      const url = await assertSafeUrl(cfg.baseURL, { allowPrivate: cfg.allowPrivate });
      return createOpenAICompatible({
        name: "custom",
        baseURL: url.toString().replace(/\/$/, ""),
        apiKey: cfg.apiKey,
        fetch: cfg.allowPrivate ? undefined : noRedirectFetch,
      })(cfg.model);
    }
    default:
      throw new ValidationError(`Unknown provider kind: ${String(cfg.kind)}`);
  }
}

/** AI SDK model for a household purpose. Throws NoProviderError("No provider configured for <purpose>"). */
export async function getModel(householdId: string, purpose: AiPurpose): Promise<LanguageModel> {
  if (purpose === "stt") throw new NoProviderError(purpose); // speech uses the transcription endpoint, see stt.ts
  const cfg = await loadConfig(householdId, purpose);
  if (!cfg || cfg.kind === "tesseract") throw new NoProviderError(purpose);
  return buildModel(cfg);
}

/** Egress level for a purpose; minimal when nothing is configured. */
export async function getEgress(householdId: string, purpose: AiPurpose): Promise<EgressLevel> {
  return (await loadConfig(householdId, purpose))?.egress ?? DEFAULT_EGRESS;
}
