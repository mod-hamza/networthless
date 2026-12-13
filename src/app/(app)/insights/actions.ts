"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { dismissAnomaly, markAnomalyExpected } from "@/server/services/anomalies";
import { listDuplicates, resolveDuplicate } from "@/server/services/duplicates";

type Err = { error: string };

function toErr(e: unknown): Err {
  if (e instanceof AppError) return { error: e.message };
  throw e;
}

export async function dismissAnomalyAction(id: string): Promise<{ ok: true } | Err> {
  const ctx = await getContext();
  try {
    await dismissAnomaly(ctx, { id });
    revalidatePath("/insights");
    return { ok: true };
  } catch (e) {
    return toErr(e);
  }
}

export async function markExpectedAction(id: string): Promise<{ ok: true } | Err> {
  const ctx = await getContext();
  try {
    await markAnomalyExpected(ctx, { id });
    revalidatePath("/insights");
    return { ok: true };
  } catch (e) {
    return toErr(e);
  }
}

export type DuplicateItem = {
  candidateId: string;
  similarity: number;
  isNewer: boolean;
  other: { id: string; date: string; amount: string; currency: string; payee: string | null };
};

export async function listDuplicatesAction(transactionId: string): Promise<{ items: DuplicateItem[] } | Err> {
  const ctx = await getContext();
  try {
    const rows = await listDuplicates(ctx, { transactionId });
    return {
      items: rows.map((r) => ({
        candidateId: r.candidateId,
        similarity: r.similarity,
        isNewer: r.isNewer,
        other: { id: r.other.id, date: r.other.date, amount: r.other.amount, currency: r.other.currency, payee: r.other.payee },
      })),
    };
  } catch (e) {
    return toErr(e);
  }
}

export async function resolveDuplicateAction(
  candidateId: string,
  action: "merge" | "keep_both" | "dismiss",
): Promise<{ ok: true; removedTransactionId: string | null } | Err> {
  const ctx = await getContext();
  try {
    const r = await resolveDuplicate(ctx, { candidateId, action });
    revalidatePath("/transactions");
    return { ok: true, removedTransactionId: r.removedTransactionId };
  } catch (e) {
    return toErr(e);
  }
}
