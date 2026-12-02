"use server";

import { restoreTransactionAction } from "@/app/(app)/transactions/actions";

export async function restoreFromTrash(id: string) {
  return restoreTransactionAction(id);
}
