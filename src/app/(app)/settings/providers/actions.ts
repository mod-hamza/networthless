"use server";

import { revalidatePath } from "next/cache";
import { stepUp } from "@/server/auth/step-up";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { deleteProvider, setMonthlyCap, testProvider, upsertProvider } from "@/server/services/providers";

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; stepUpRequired?: boolean };

async function run<T extends object>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    revalidatePath("/settings/providers");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message, stepUpRequired: (e.code as string) === "step_up_required" };
    throw e;
  }
}

export type SaveProviderInput = {
  purpose: "agent" | "categorization" | "ocr" | "stt";
  kind: string;
  model: string;
  apiKey: string;
  clearKey: boolean;
  baseURL: string;
  egress: "minimal" | "standard" | "full";
  allowPrivate: boolean;
};

export async function saveProviderAction(input: SaveProviderInput) {
  return run(async () => {
    const v = await upsertProvider(await getContext(), {
      purpose: input.purpose,
      kind: input.kind,
      model: input.model,
      apiKey: input.apiKey || undefined,
      clearKey: input.clearKey,
      baseURL: input.baseURL.trim() || undefined,
      egress: input.egress,
      allowPrivate: input.allowPrivate,
    });
    return { keySet: v.keySet };
  });
}

export async function deleteProviderAction(purpose: SaveProviderInput["purpose"]) {
  return run(async () => deleteProvider(await getContext(), { purpose }));
}

export async function setCapAction(dollars: number) {
  return run(async () => setMonthlyCap(await getContext(), { capCents: Math.round(dollars * 100) }));
}

export async function stepUpAction(password: string, code: string) {
  return run(async () => {
    await stepUp(await getContext(), { password, code: code || undefined });
    return {};
  });
}

/** Always resolves: a failing provider is a result, not a thrown error. */
export async function testProviderAction(purpose: SaveProviderInput["purpose"]): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  try {
    return await testProvider(await getContext(), { purpose });
  } catch (e) {
    if (e instanceof AppError) return { ok: false, latencyMs: 0, error: e.message };
    throw e;
  }
}
