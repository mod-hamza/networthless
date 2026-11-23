"use server";

import { revalidatePath } from "next/cache";
import { AppError } from "@/server/errors";
import { getContext } from "@/server/auth/session";
import { stepUp } from "@/server/auth/step-up";
import { createToken, revokeAllTokens, revokeToken } from "@/server/services/api-tokens";
import { revokeSession } from "@/server/services/auth";
import { beginTotpEnroll, confirmTotp, disableTotp, regenerateRecoveryCodes } from "@/server/services/security";

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; stepUpRequired?: boolean };

async function run<T extends object>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    revalidatePath("/settings/security");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof AppError) {
      return { ok: false, error: e.message, stepUpRequired: (e.code as string) === "step_up_required" };
    }
    throw e;
  }
}

export async function beginEnrollAction() {
  return run(async () => beginTotpEnroll(await getContext(), {}));
}

export async function confirmEnrollAction(code: string) {
  return run(async () => confirmTotp(await getContext(), { code }));
}

export async function disableTotpAction(password: string, code: string) {
  return run(async () => disableTotp(await getContext(), { password, code }));
}

export async function regenerateCodesAction() {
  return run(async () => regenerateRecoveryCodes(await getContext(), {}));
}

export async function stepUpAction(password: string, code: string) {
  return run(async () => {
    await stepUp(await getContext(), { password, code: code || undefined });
    return {};
  });
}

export async function revokeSessionAction(sessionId: string) {
  return run(async () => revokeSession(await getContext(), { sessionId }));
}

export async function createTokenAction(input: { name: string; scopes: string; expiresInDays: string; ips: string }) {
  return run(async () => {
    const days = Number(input.expiresInDays);
    const list = (s: string) => s.split(/[\s,]+/).filter(Boolean);
    return createToken(await getContext(), {
      name: input.name,
      scopes: list(input.scopes),
      expiresAt: days > 0 ? new Date(Date.now() + days * 86_400_000) : undefined,
      ipAllowlist: list(input.ips),
    });
  });
}

export async function revokeTokenAction(id: string) {
  return run(async () => revokeToken(await getContext(), { id }));
}

export async function revokeAllTokensAction() {
  return run(async () => revokeAllTokens(await getContext(), {}));
}
