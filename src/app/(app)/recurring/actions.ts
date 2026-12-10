"use server";

import { revalidatePath } from "next/cache";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { toMinor } from "@/lib/money";
import { getContext, type SessionContext } from "@/server/auth/session";
import { AppError, ValidationError } from "@/server/errors";
import { createBill, markPaid } from "@/server/services/bills";
import { createInstallmentPlan } from "@/server/services/installments";
import {
  confirmOccurrence,
  createTemplate,
  deleteTemplate,
  editOccurrence,
  skipOccurrence,
  updateTemplate,
} from "@/server/services/recurring";
import { convertSuggestion, updateSubscription } from "@/server/services/subscriptions";
import { ruleFrom } from "./format";
import type { Freq, TemplateForm } from "./types";

export type ActionResult = { ok: true } | { error: string };

async function run(fn: (ctx: SessionContext) => Promise<unknown>): Promise<ActionResult> {
  try {
    await fn(await getContext());
    revalidatePath("/recurring");
    revalidatePath("/");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

/** Decimal input to positive minor units, using the currency's exponent. */
function amountMinor(amount: string, currency: string): bigint {
  const v = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) throw new ValidationError("Enter an amount like 12.50");
  return toMinor(v, isoDecimals(currency));
}

function optionalMinor(amount: string | null | undefined, currency: string): bigint | undefined {
  return amount && amount.trim() ? amountMinor(amount, currency) : undefined;
}

// Templates

export async function saveTemplateAction(form: TemplateForm): Promise<ActionResult> {
  return run(async (ctx) => {
    const common = {
      name: form.name,
      rule: ruleFrom(form),
      amountModel: form.amountModel,
      amount: amountMinor(form.amount, form.currency),
      categoryId: form.categoryId,
      payeeId: form.payeeId,
      notes: form.notes.trim() || null,
      autoPost: form.autoPost,
    };
    if (form.id) {
      await updateTemplate(ctx, { id: form.id, ...common });
    } else {
      await createTemplate(ctx, {
        ...common,
        type: form.type,
        accountId: form.accountId,
        toAccountId: form.toAccountId,
      });
    }
  });
}

export async function setTemplateActiveAction(id: string, active: boolean): Promise<ActionResult> {
  return run((ctx) => updateTemplate(ctx, { id, active }));
}

export async function deleteTemplateAction(id: string): Promise<ActionResult> {
  return run((ctx) => deleteTemplate(ctx, { id }));
}

// Occurrences

export async function confirmOccurrenceAction(input: {
  id: string;
  amount: string;
  currency: string;
  date: string;
  status: "pending" | "cleared";
}): Promise<ActionResult> {
  return run((ctx) =>
    confirmOccurrence(ctx, {
      id: input.id,
      amount: amountMinor(input.amount, input.currency),
      date: input.date,
      status: input.status,
    }),
  );
}

export async function editOccurrenceAction(input: {
  id: string;
  amount: string;
  currency: string;
  date: string;
}): Promise<ActionResult> {
  return run((ctx) =>
    editOccurrence(ctx, {
      id: input.id,
      amount: amountMinor(input.amount, input.currency),
      date: input.date,
    }),
  );
}

export async function skipOccurrenceAction(id: string): Promise<ActionResult> {
  return run((ctx) => skipOccurrence(ctx, { id }));
}

// Bills

export async function markBillPaidAction(input: {
  billId: string;
  currency: string;
  transactionId?: string;
  accountId?: string;
  amount?: string;
  date?: string;
}): Promise<ActionResult> {
  return run((ctx) =>
    markPaid(ctx, {
      billId: input.billId,
      transactionId: input.transactionId || undefined,
      accountId: input.accountId || undefined,
      amount: optionalMinor(input.amount, input.currency),
      date: input.date || undefined,
    }),
  );
}

export async function createBillAction(input: {
  name: string;
  amount: string;
  currency: string;
  dueDate: string;
  accountId: string;
  reminderLeadDays: number[];
}): Promise<ActionResult> {
  return run((ctx) =>
    createBill(ctx, {
      name: input.name,
      amount: amountMinor(input.amount, input.currency),
      accountId: input.accountId,
      dueDate: input.dueDate,
      reminderLeadDays: input.reminderLeadDays,
      autoPost: false,
    }),
  );
}

// Subscriptions

export async function setSubscriptionStatusAction(
  id: string,
  status: "active" | "paused" | "cancelled",
): Promise<ActionResult> {
  return run((ctx) => updateSubscription(ctx, { id, status }));
}

export async function convertSuggestionAction(payeeId: string): Promise<ActionResult> {
  return run((ctx) => convertSuggestion(ctx, { payeeId }));
}

// Installments

export async function createInstallmentAction(input: {
  name: string;
  total: string;
  fee: string;
  currency: string;
  paymentCount: number;
  frequency: Freq;
  firstDate: string;
  accountId: string;
}): Promise<ActionResult> {
  return run((ctx) =>
    createInstallmentPlan(ctx, {
      name: input.name,
      totalAmount: amountMinor(input.total, input.currency),
      feeAmount: optionalMinor(input.fee, input.currency) ?? null,
      paymentCount: input.paymentCount,
      frequency: input.frequency,
      firstDate: input.firstDate,
      accountId: input.accountId,
    }),
  );
}
