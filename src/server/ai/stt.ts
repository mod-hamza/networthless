import { ValidationError } from "../errors";
import { assertSafeUrl } from "../notify/ssrf";
import { NoProviderError, loadConfig } from "./registry";

export interface STTProvider {
  transcribe(input: { audio: Uint8Array; mimeType: string; filename?: string; language?: string }): Promise<{ text: string }>;
}

export const DEFAULT_STT_BASE_URL = "https://api.openai.com/v1";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export type SttConfig = { baseURL: string; apiKey?: string; model: string; allowPrivate: boolean };

/** OpenAI-compatible POST {baseURL}/audio/transcriptions (covers OpenAI, Groq, local Whisper servers). */
export function createSttProvider(cfg: SttConfig): STTProvider {
  return {
    async transcribe({ audio, mimeType, filename, language }) {
      if (audio.byteLength === 0) throw new ValidationError("Empty audio");
      if (audio.byteLength > MAX_AUDIO_BYTES) throw new ValidationError("Audio is larger than 25 MB");
      const url = await assertSafeUrl(`${cfg.baseURL.replace(/\/+$/, "")}/audio/transcriptions`, { allowPrivate: cfg.allowPrivate });
      const form = new FormData();
      form.set("model", cfg.model);
      form.set("response_format", "json");
      if (language) form.set("language", language);
      form.set("file", new Blob([Buffer.from(audio)], { type: mimeType }), filename ?? "audio.webm");
      const res = await fetch(url, {
        method: "POST",
        headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new ValidationError(`Transcription failed (HTTP ${res.status})`);
      const json = (await res.json()) as { text?: unknown };
      if (typeof json.text !== "string") throw new ValidationError("Transcription response had no text");
      return { text: json.text.trim() };
    },
  };
}

export async function getSttProvider(householdId: string): Promise<STTProvider> {
  const cfg = await loadConfig(householdId, "stt");
  if (!cfg) throw new NoProviderError("stt");
  return createSttProvider({
    baseURL: cfg.kind === "openai" ? DEFAULT_STT_BASE_URL : (cfg.baseURL ?? ""),
    apiKey: cfg.apiKey,
    model: cfg.model || "whisper-1",
    allowPrivate: cfg.allowPrivate,
  });
}
