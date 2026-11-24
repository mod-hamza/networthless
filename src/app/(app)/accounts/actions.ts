"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { archiveAccount, createAccount, deleteAccount, updateAccount } from "@/server/services/accounts";

export type AccountInput = Parameters<typeof createAccount>[1];
export type AccountUpdateInput = Parameters<typeof updateAccount>[1];
export type ActionResult = { error: string } | { ok: true; id: string };

async function run(fn: () => Promise<{ id: string }>): Promise<ActionResult> {
  try {
    const row = await fn();
    revalidatePath("/accounts");
    revalidatePath(`/accounts/${row.id}`);
    return { ok: true, id: row.id };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function createAccountAction(input: AccountInput): Promise<ActionResult> {
  return run(async () => createAccount(await getContext(), input));
}

export async function updateAccountAction(input: AccountUpdateInput): Promise<ActionResult> {
  return run(async () => updateAccount(await getContext(), input));
}

export async function archiveAccountAction(id: string, archived: boolean): Promise<ActionResult> {
  return run(async () => archiveAccount(await getContext(), { id, archived }));
}

export async function deleteAccountAction(id: string): Promise<ActionResult> {
  return run(async () => deleteAccount(await getContext(), { id }));
}
