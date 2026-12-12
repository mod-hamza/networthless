"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { addAssetValue, addPricePoint } from "@/server/services/holdings";
import { rebuildSnapshots } from "@/server/services/networth";

export type NwResult = { error: string } | { ok: true };

async function run(fn: () => Promise<unknown>): Promise<NwResult> {
  try {
    await fn();
    revalidatePath("/net-worth");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

/** `price` is a decimal string like "12.3456" (prices keep sub-cent precision). */
export async function addPriceAction(input: { holdingId: string; price: string; date: string | null }): Promise<NwResult> {
  return run(async () => addPricePoint(await getContext(), { holdingId: input.holdingId, price: input.price, date: input.date ?? undefined }));
}

/** `value` is minor units as a string. */
export async function addAssetValueAction(input: { accountId: string; value: string; date: string | null }): Promise<NwResult> {
  return run(async () => addAssetValue(await getContext(), { accountId: input.accountId, value: input.value, date: input.date ?? undefined }));
}

export async function rebuildHistoryAction(fromDate: string): Promise<NwResult> {
  return run(async () => rebuildSnapshots(await getContext(), { fromDate }));
}
