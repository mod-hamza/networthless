"use server";

import { revalidatePath } from "next/cache";
import { toMinor } from "@/lib/money";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createContact } from "@/server/services/contacts";
import { listMatchCandidates, markReimbursable, matchReimbursement } from "@/server/services/reimbursements";
import { contactLedger, createSharedExpense, settleUp } from "@/server/services/shared-expenses";
import { listTransactions } from "@/server/services/transactions";
import { decimalsOf } from "../budgets/dto";
import type { CandidateDTO, ExpenseOption, LedgerEntryDTO } from "./dto";

type Result<T extends object = object> = ({ error?: undefined } & T) | { error: string };

class BadAmount extends Error {}

async function guard<T extends object>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError || e instanceof BadAmount) return { error: e.message };
    throw e;
  }
}

/** Decimal string to minor-unit string. */
function minor(amount: string, decimals: number): string {
  const t = amount.trim().replace(",", ".");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) throw new BadAmount("That amount is not a number.");
  return toMinor(t, decimals).toString();
}

export async function addContactAction(input: { name: string; email: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await createContact(ctx, { name: input.name, email: input.email.trim() || null });
    revalidatePath("/shared");
    return {};
  });
}

export async function addSharedExpenseAction(input: {
  payer: string;
  total: string;
  currency: string;
  date: string;
  description: string;
  categoryId: string | null;
  accountId: string | null;
  splitMode: "equal" | "exact" | "percent" | "shares";
  participants: { contactId: string; value: string }[];
}): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    const dec = decimalsOf(input.currency);
    await createSharedExpense(ctx, {
      payer: input.payer,
      total: minor(input.total, dec),
      currency: input.currency,
      date: input.date,
      description: input.description,
      categoryId: input.categoryId,
      accountId: input.accountId ?? undefined,
      splitMode: input.splitMode,
      participants: input.participants.map((p) => ({
        contactId: p.contactId,
        value: input.splitMode === "exact" ? minor(p.value || "0", dec) : p.value || "0",
      })),
    });
    revalidatePath("/shared");
    return {};
  });
}

export async function settleUpAction(input: {
  contactId: string;
  currency: string;
  amount: string;
  direction: "received" | "paid";
  accountId: string | null;
}): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await settleUp(ctx, {
      contactId: input.contactId,
      currency: input.currency,
      amount: minor(input.amount, decimalsOf(input.currency)),
      direction: input.direction,
      accountId: input.accountId ?? undefined,
    });
    revalidatePath("/shared");
    return {};
  });
}

export async function ledgerAction(contactId: string): Promise<Result<{ entries: LedgerEntryDTO[] }>> {
  return guard(async () => {
    const ctx = await getContext();
    const l = await contactLedger(ctx, { contactId });
    return {
      entries: l.entries.map((e) => ({
        kind: e.kind,
        id: e.id,
        date: e.date,
        description: e.description,
        currency: e.currency,
        decimals: decimalsOf(e.currency),
        delta: e.delta.toString(),
        balanceAfter: e.balanceAfter.toString(),
      })),
    };
  });
}

export async function recentExpensesAction(): Promise<Result<{ items: ExpenseOption[] }>> {
  return guard(async () => {
    const ctx = await getContext();
    const res = await listTransactions(ctx, { limit: 60 });
    return {
      items: res.items
        .filter((t) => t.type === "expense" && t.amount < 0n && t.reimbursementStatus === "none")
        .map((t) => ({
          id: t.id,
          label: `${t.date} ${t.payeeName ?? t.notes ?? t.rawPayee ?? "Expense"}`,
          currency: t.currency,
          decimals: decimalsOf(t.currency),
          amount: (-t.amount).toString(),
        })),
    };
  });
}

export async function markReimbursableAction(input: { transactionId: string; expected: string; currency: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await markReimbursable(ctx, { transactionId: input.transactionId, expectedAmount: minor(input.expected, decimalsOf(input.currency)) });
    revalidatePath("/shared");
    return {};
  });
}

export async function candidatesAction(currency: string): Promise<Result<{ items: CandidateDTO[] }>> {
  return guard(async () => {
    const ctx = await getContext();
    const rows = await listMatchCandidates(ctx, { currency });
    return {
      items: rows.map((r) => ({
        id: r.id,
        date: r.date,
        description: r.description,
        amount: r.amount.toString(),
        currency: r.currency,
        decimals: decimalsOf(r.currency),
      })),
    };
  });
}

export async function matchReimbursementAction(input: { transactionId: string; incomingTransactionId: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await matchReimbursement(ctx, input);
    revalidatePath("/shared");
    return {};
  });
}
