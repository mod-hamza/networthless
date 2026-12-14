/** Client-safe constants (no db or crypto imports). */
export const AI_PURPOSES = ["agent", "categorization", "ocr", "stt"] as const;
export type AiPurpose = (typeof AI_PURPOSES)[number];
export type PresetKind = "anthropic" | "openai" | "google" | "openrouter" | "openai_compatible";

export const KIND_LABELS: Record<PresetKind, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google Gemini",
  openrouter: "OpenRouter",
  openai_compatible: "OpenAI-compatible (Ollama, LM Studio, vLLM, Groq, ...)",
};

/** Suggestions only; any model id is accepted. */
export const MODEL_PRESETS: Record<PresetKind, string[]> = {
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  openai: ["gpt-5-mini", "gpt-5", "gpt-5-nano"],
  google: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"],
  openrouter: ["anthropic/claude-sonnet-5-5", "openai/gpt-5-mini", "google/gemini-2.5-flash"],
  openai_compatible: ["llama3.1", "qwen2.5", "mistral-small", "deepseek-chat"],
};

export const STT_KINDS = ["openai", "openai_compatible"] as const;
export type SttKind = (typeof STT_KINDS)[number];
export const STT_MODEL_PRESETS = ["whisper-1", "gpt-4o-mini-transcribe", "whisper-large-v3"];

