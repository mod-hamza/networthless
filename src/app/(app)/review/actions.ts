"use server";

import { confirmDraftAction, discardDraftAction } from "@/app/(app)/transactions/actions";

export async function confirmDraft(id: string) {
  return confirmDraftAction(id);
}

export async function discardDraft(id: string) {
  return discardDraftAction(id);
}
