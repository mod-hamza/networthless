import { generateText, Output, stepCountIs, streamText, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { z } from "zod";
import { getModel, type AiPurpose } from "./registry";
import { assertUnderCap, recordUsage } from "./usage";

let testModel: LanguageModel | null = null;

/** Tests: route every call to this model (e.g. `new MockLanguageModelV4(...)` from "ai/test"). Pass null to reset. */
export function setTestModel(model: LanguageModel | null): void {
  testModel = model;
}

export function hasTestModel(): boolean {
  return testModel !== null;
}

function modelId(m: LanguageModel): string {
  return typeof m === "string" ? m : m.modelId;
}

/** Test model if set, else the household's configured model. Also returns its id for pricing. */
export async function resolveModel(householdId: string, purpose: AiPurpose): Promise<LanguageModel> {
  return testModel ?? (await getModel(householdId, purpose));
}
export { modelId };
const resolve = resolveModel;

export type StructuredArgs<T> = {
  householdId: string;
  purpose: Exclude<AiPurpose, "stt">;
  schema: z.ZodType<T>;
  system: string;
  prompt?: string;
  /** Use instead of `prompt` for multimodal input (image parts). */
  messages?: ModelMessage[];
};

/** Structured output validated by the zod schema. Enforces the monthly cap and records usage. */
export async function generateStructured<T>(args: StructuredArgs<T>): Promise<{ object: T; inputTokens: number; outputTokens: number }> {
  await assertUnderCap(args.householdId);
  const model = await resolve(args.householdId, args.purpose);
  const base = { model, output: Output.object({ schema: args.schema }), system: args.system, temperature: 0 };
  const res = await generateText(args.messages ? { ...base, messages: args.messages } : { ...base, prompt: args.prompt ?? "" });
  const inputTokens = res.usage.inputTokens ?? 0;
  const outputTokens = res.usage.outputTokens ?? 0;
  await recordUsage({ householdId: args.householdId, model: modelId(model), inputTokens, outputTokens });
  return { object: res.output as T, inputTokens, outputTokens };
}

export type ChatArgs<TOOLS extends ToolSet> = {
  householdId: string;
  purpose?: "agent" | "categorization" | "ocr";
  system: string;
  messages: ModelMessage[];
  tools?: TOOLS;
  /** Max model/tool round trips. Default 8. */
  maxSteps?: number;
  abortSignal?: AbortSignal;
};

/** Streaming tool-calling loop. Usage is recorded when the stream finishes. */
export async function chatWithTools<TOOLS extends ToolSet = ToolSet>(args: ChatArgs<TOOLS>) {
  await assertUnderCap(args.householdId);
  const model = await resolve(args.householdId, args.purpose ?? "agent");
  return streamText({
    model,
    system: args.system,
    messages: args.messages,
    tools: args.tools,
    stopWhen: stepCountIs(args.maxSteps ?? 8),
    abortSignal: args.abortSignal,
    onFinish: async (event) => {
      try {
        await recordUsage({
          householdId: args.householdId,
          model: modelId(model),
          inputTokens: event.totalUsage.inputTokens ?? 0,
          outputTokens: event.totalUsage.outputTokens ?? 0,
        });
      } catch {
        // Accounting failure must not break the reply.
      }
    },
  });
}
