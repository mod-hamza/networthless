import { MockLanguageModelV4 } from "ai/test";

/** A mock model that answers every call with the given JSON object and token counts. */
export function mockJsonModel(answer: unknown, tokens: { input: number; output: number } = { input: 100, output: 20 }, modelId = "mock-model") {
  return new MockLanguageModelV4({
    modelId,
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(answer) }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: {
        inputTokens: { total: tokens.input, noCache: tokens.input, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: tokens.output, text: tokens.output, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}
