"use server";

import { revalidatePath } from "next/cache";
import { PERMISSION_ACTIONS, PERMISSION_LEVELS } from "@/db/schema/agent";
import type { AgentPolicy } from "@/server/agent/store";
import { getContext } from "@/server/auth/session";
import { stepUp } from "@/server/auth/step-up";
import { AppError } from "@/server/errors";
import { killSwitch, updateAgentSettings } from "@/server/services/agent-settings";

export type SettingsPatch = {
  masterEnabled?: boolean;
  nlEntryEnabled?: boolean;
  untrustedConfirm?: boolean;
  bulkLimit?: number;
  permissionMatrix?: Partial<Record<(typeof PERMISSION_ACTIONS)[number], (typeof PERMISSION_LEVELS)[number]>>;
};
export type SettingsResult =
  | { ok: true; settings: AgentPolicy }
  | { ok: false; error: string; stepUpRequired?: boolean };

function fail(e: unknown): { ok: false; error: string; stepUpRequired?: boolean } {
  if (e instanceof AppError) return { ok: false, error: e.message, stepUpRequired: (e.code as string) === "step_up_required" };
  return { ok: false, error: "Something went wrong. Try again." };
}

export async function updateSettingsAction(patch: SettingsPatch): Promise<SettingsResult> {
  const ctx = await getContext();
  try {
    const settings = await updateAgentSettings(ctx, patch);
    revalidatePath("/settings/agent");
    revalidatePath("/agent");
    return { ok: true, settings };
  } catch (e) {
    return fail(e);
  }
}

export async function killSwitchAction(): Promise<{ ok: true; tokensRevoked: number; approvalsRejected: number } | { ok: false; error: string; stepUpRequired?: boolean }> {
  const ctx = await getContext();
  try {
    const r = await killSwitch(ctx, {});
    revalidatePath("/settings/agent");
    revalidatePath("/agent");
    return { ok: true, tokensRevoked: r.tokensRevoked, approvalsRejected: r.approvalsRejected };
  } catch (e) {
    return fail(e);
  }
}

export async function stepUpAction(password: string, code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getContext();
  try {
    await stepUp(ctx, { password, code: code.trim() || undefined });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof AppError ? e.message : "Something went wrong. Try again." };
  }
}
