"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createLinkCode, unlink } from "@/server/services/telegram-link";

export type CodeResult = { ok: true; code: string; expiresAt: string } | { ok: false; error: string };

export async function createCodeAction(): Promise<CodeResult> {
  try {
    const r = await createLinkCode(await getContext(), {});
    return { ok: true, code: r.code, expiresAt: r.expiresAt.toISOString() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function unlinkAction(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await unlink(await getContext(), { id });
    revalidatePath("/settings/telegram");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
