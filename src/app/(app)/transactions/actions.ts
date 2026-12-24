"use server";

import { revalidatePath } from "next/cache";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import type { ActionResult, SavedViewDTO, TxDetail } from "@/components/transactions/types";
import { cleanDecimal, viewToQuery } from "@/components/transactions/url";
import { toMinor } from "@/lib/money";
import { getContext } from "@/server/auth/session";
import { AppError, ValidationError } from "@/server/errors";
import { listAccounts } from "@/server/services/accounts";
import { getHousehold } from "@/server/services/household";
import { createSavedView, deleteSavedView } from "@/server/services/saved-views";
import { globalSearch } from "@/server/services/search";
import {
  bulkUpdate,
  confirmDraft,
  createRefund,
  createTransaction,
  createTransfer,
  deleteTransaction,
  discardDraft,
  getTransaction,
  restoreTransaction,
  updateTransaction,
} from "@/server/services/transactions";
import { plain } from "./lookups";
import { parseListParams } from "./params";

const PATHS = ["/transactions", "/review", "/trash"];

async function run<T extends object>(fn: () => Promise<T>, paths: string[] = PATHS): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    for (const p of paths) revalidatePath(p);
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

/** Decimal string (magnitude) -> minor units with the given sign. */
function minor(amount: string, decimals: number, negative: boolean): bigint {
  const d = cleanDecimal(amount);
  if (d === null) throw new ValidationError("Enter a valid amount");
  const m = toMinor(d.replace("-", ""), decimals);
  return negative ? -m : m;
}

/* ---------------- reads ---------------- */

export async function getTransactionAction(id: string): Promise<ActionResult<{ tx: TxDetail }>> {
  return run(async () => ({ tx: plain<TxDetail>(await getTransaction(await getContext(), { id })) }), []);
}

export async function searchAction(q: string) {
  const query = q.trim();
  if (!query) return null;
  try {
    return plain<Awaited<ReturnType<typeof globalSearch>>>(await globalSearch(await getContext(), { q: query, limit: 5 }));
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e;
  }
}

/* ---------------- writes ---------------- */

export type SaveInput = {
  id: string;
  date?: string;
  /** magnitude, decimal string */
  amount?: string;
  payeeId?: string | null;
  payeeName?: string;
  splits?: { categoryId: string | null; amount: string; note: string | null }[];
  tagIds?: string[];
  notes?: string | null;
  status?: "pending" | "cleared";
  /** decimal string = manual FX override; null = automatic */
  fxRate?: string | null;
};

export type SaveResult = { id: string; suggestRule: boolean; payeeName: string | null; categoryId: string | null };

export async function saveTransactionAction(input: SaveInput): Promise<ActionResult<SaveResult>> {
  return run(async () => {
    const ctx = await getContext();
    const cur = await getTransaction(ctx, { id: input.id });
    const decimals = isoDecimals(cur.currency);
    const negative = cur.amount < 0n;
    const patch: Parameters<typeof updateTransaction>[1] = { id: input.id };
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.status !== undefined) patch.status = input.status;
    if (input.tagIds) patch.tagIds = input.tagIds;
    if (input.payeeId !== undefined) patch.payeeId = input.payeeId;
    else if (input.payeeName) patch.payeeName = input.payeeName;
    if (cur.type !== "transfer") {
      if (input.date) patch.date = input.date;
      if (input.amount !== undefined) patch.amount = minor(input.amount, decimals, negative);
      if (input.splits) {
        patch.splits = input.splits.map((s) => ({
          categoryId: s.categoryId,
          amount: minor(s.amount, decimals, negative),
          note: s.note,
        }));
      }
      if (input.fxRate !== undefined) patch.fxRate = input.fxRate;
    }
    const out = await updateTransaction(ctx, patch);
    return {
      id: input.id,
      suggestRule: out.suggestRule,
      payeeName: out.payeeName,
      categoryId: out.splits.length === 1 ? out.splits[0].categoryId : null,
    };
  });
}

export async function setCategoryAction(id: string, categoryId: string | null): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    await updateTransaction(await getContext(), { id, categoryId });
    return { id };
  });
}

export async function deleteTransactionAction(id: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    await deleteTransaction(await getContext(), { id });
    return { id };
  });
}

export async function restoreTransactionAction(id: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    await restoreTransaction(await getContext(), { id });
    return { id };
  });
}

export async function confirmDraftAction(id: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    await confirmDraft(await getContext(), { id });
    return { id };
  });
}

export async function discardDraftAction(id: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    await discardDraft(await getContext(), { id });
    return { id };
  });
}

export type BulkAction =
  | { kind: "category"; categoryId: string | null }
  | { kind: "tag"; tagId: string }
  | { kind: "status"; status: "pending" | "cleared" }
  | { kind: "delete" };

export async function bulkAction(ids: string[], action: BulkAction): Promise<ActionResult<{ updated: number; skipped: number }>> {
  return run(async () => {
    const ctx = await getContext();
    const r =
      action.kind === "delete"
        ? await bulkUpdate(ctx, { ids, delete: true })
        : await bulkUpdate(ctx, {
            ids,
            set:
              action.kind === "category"
                ? { categoryId: action.categoryId }
                : action.kind === "tag"
                  ? { addTagIds: [action.tagId] }
                  : { status: action.status },
          });
    return { updated: r.updated, skipped: r.skipped.length };
  });
}

export async function createRefundAction(originalId: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const ctx = await getContext();
    const orig = await getTransaction(ctx, { id: originalId });
    const refunded = orig.linked.refunds.reduce((a, r) => a + r.amount, 0n);
    const remaining = -orig.amount - refunded;
    if (orig.type !== "expense" || remaining <= 0n) throw new ValidationError("Nothing left to refund on this transaction");
    const r = await createRefund(ctx, { originalId, amount: remaining });
    return { id: r.id };
  });
}

export type NewTxInput = {
  type: "expense" | "income";
  accountId: string;
  date: string;
  amount: string;
  payeeId?: string | null;
  payeeName?: string;
  categoryId?: string | null;
  notes?: string | null;
};

export async function createTransactionAction(input: NewTxInput): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const ctx = await getContext();
    const acct = (await listAccounts(ctx, {})).find((a) => a.id === input.accountId);
    if (!acct) throw new ValidationError("Pick an account");
    const amount = minor(input.amount, isoDecimals(acct.currency), input.type === "expense");
    const t = await createTransaction(ctx, {
      accountId: input.accountId,
      date: input.date,
      amount,
      type: input.type,
      categoryId: input.categoryId ?? null,
      notes: input.notes || null,
      ...(input.payeeId ? { payeeId: input.payeeId } : input.payeeName ? { payeeName: input.payeeName } : {}),
    });
    return { id: t.id };
  });
}

export type NewTransferInput = {
  fromAccountId: string;
  toAccountId: string;
  date: string;
  amountFrom: string;
  amountTo?: string;
  feeAmount?: string;
  feeCategoryId?: string | null;
  notes?: string | null;
};

export async function createTransferAction(input: NewTransferInput): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const ctx = await getContext();
    const accounts = await listAccounts(ctx, {});
    const from = accounts.find((a) => a.id === input.fromAccountId);
    const to = accounts.find((a) => a.id === input.toAccountId);
    if (!from || !to) throw new ValidationError("Pick both accounts");
    const fee = input.feeAmount?.trim() ? minor(input.feeAmount, isoDecimals(from.currency), false) : null;
    const r = await createTransfer(ctx, {
      fromAccountId: from.id,
      toAccountId: to.id,
      date: input.date,
      amountFrom: minor(input.amountFrom, isoDecimals(from.currency), false),
      amountTo: input.amountTo?.trim() ? minor(input.amountTo, isoDecimals(to.currency), false) : undefined,
      notes: input.notes || null,
      fee: fee ? { amount: fee, categoryId: input.feeCategoryId ?? null } : undefined,
    });
    return { id: r.from.id };
  });
}

/* ---------------- saved views ---------------- */

export async function saveViewAction(name: string, query: string): Promise<ActionResult<{ view: SavedViewDTO }>> {
  return run(
    async () => {
      const ctx = await getContext();
      const hh = await getHousehold(ctx, {});
      const sp = Object.fromEntries(new URLSearchParams(query));
      const { filter, sortBy, sortDir } = parseListParams(sp, hh.baseCurrencyDecimals);
      const row = await createSavedView(ctx, { name, scope: "transactions", filter, sort: { sortBy, sortDir } });
      return { view: { id: row.id, name: row.name, query: viewToQuery(row.filter, row.sort, hh.baseCurrencyDecimals) } };
    },
    ["/transactions"],
  );
}

export async function deleteViewAction(id: string): Promise<ActionResult<{ id: string }>> {
  return run(
    async () => {
      await deleteSavedView(await getContext(), { id });
      return { id };
    },
    ["/transactions"],
  );
}
