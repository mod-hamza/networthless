"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { confirmReceipt, confirmReceipts, type ConfirmReceiptInput } from "@/server/services/receipts";
import { discardDraft } from "@/server/services/transactions";

type Err = { error: string };

async function run<T extends object>(fn: () => Promise<T>): Promise<({ ok: true } & T) | Err> {
  try {
    const r = await fn();
    revalidatePath("/review");
    revalidatePath("/transactions");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function confirmDraft(input: ConfirmReceiptInput) {
  return run(async () => confirmReceipt(await getContext(), input));
}

export async function confirmBatch(ids: string[]) {
  return run(async () => confirmReceipts(await getContext(), { ids }));
}

export async function discardDraftAction(id: string) {
  return run(async () => {
    await discardDraft(await getContext(), { id });
    return { id };
  });
}
