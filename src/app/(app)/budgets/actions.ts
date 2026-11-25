"use server";

import { revalidatePath } from "next/cache";
import { toMinor } from "@/lib/money";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import {
  createBudget,
  getBudgetStatus,
  moveMoney,
  recalculateBudget,
  removeBudgetCategory,
  reverseMove,
  setAllocation,
  setBudgetCategory,
  suggestAllocations,
} from "@/server/services/budgets";
import { decimalsOf } from "./dto";

type Result<T extends object = object> = ({ error?: undefined } & T) | { error: string };

async function guard<T extends object>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    if (e instanceof BadAmount) return { error: e.message };
    throw e;
  }
}

class BadAmount extends Error {}

/** Decimals of the budget's currency. Also proves the budget belongs to the household. */
async function decimalsFor(budgetId: string): Promise<number> {
  const ctx = await getContext();
  const s = await getBudgetStatus(ctx, { budgetId });
  return decimalsOf(s.budget.currency);
}

/** Decimal string to minor-unit string. */
function minor(amount: string, decimals: number): string {
  const t = amount.trim().replace(",", ".");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) throw new BadAmount("That amount is not a number.");
  return toMinor(t, decimals).toString();
}

export async function createBudgetAction(input: {
  name: string;
  method: "tracking" | "limits" | "envelope";
  periodType: "monthly" | "custom_day" | "weekly" | "biweekly" | "custom_range";
  periodAnchor?: string;
  periodAnchorDay?: number;
  rangeEnd?: string;
  currency?: string;
}): Promise<Result<{ id: string }>> {
  return guard(async () => {
    const ctx = await getContext();
    const row = await createBudget(ctx, {
      name: input.name,
      method: input.method,
      periodType: input.periodType,
      periodAnchor: input.periodAnchor || null,
      periodAnchorDay: input.periodAnchorDay ?? null,
      rangeEnd: input.rangeEnd || null,
      currency: input.currency || undefined,
    });
    revalidatePath("/budgets");
    return { id: row.id };
  });
}

export async function setAllocationAction(input: { budgetId: string; categoryId: string; periodStart: string; amount: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    const dec = await decimalsFor(input.budgetId);
    await setAllocation(ctx, { budgetId: input.budgetId, categoryId: input.categoryId, periodStart: input.periodStart, amount: minor(input.amount, dec) });
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function moveMoneyAction(input: {
  budgetId: string;
  periodStart: string;
  fromCategoryId: string | null;
  toCategoryId: string | null;
  amount: string;
  reason: string;
}): Promise<Result<{ moveId: string; amountMinor: string }>> {
  return guard(async () => {
    const ctx = await getContext();
    const dec = await decimalsFor(input.budgetId);
    const row = await moveMoney(ctx, {
      budgetId: input.budgetId,
      periodStart: input.periodStart,
      fromCategoryId: input.fromCategoryId,
      toCategoryId: input.toCategoryId,
      amount: minor(input.amount, dec),
      reason: input.reason.trim() || null,
    });
    revalidatePath(`/budgets/${input.budgetId}`);
    return { moveId: row.id, amountMinor: row.amount.toString() };
  });
}

export async function reverseMoveAction(input: { budgetId: string; moveId: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await reverseMove(ctx, { moveId: input.moveId });
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function setCategoryConfigAction(input: {
  budgetId: string;
  categoryId: string;
  rolloverMode: "reset" | "carry_surplus" | "carry_both";
  isSinking: boolean;
  targetAmount: string;
  targetDate: string;
}): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    const dec = await decimalsFor(input.budgetId);
    await setBudgetCategory(ctx, {
      budgetId: input.budgetId,
      categoryId: input.categoryId,
      rolloverMode: input.rolloverMode,
      isSinking: input.isSinking,
      sinkingTargetAmount: input.isSinking && input.targetAmount.trim() ? minor(input.targetAmount, dec) : null,
      sinkingTargetDate: input.isSinking && input.targetDate ? input.targetDate : null,
    });
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function addCategoriesAction(input: { budgetId: string; categoryIds: string[] }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    for (const categoryId of input.categoryIds) await setBudgetCategory(ctx, { budgetId: input.budgetId, categoryId });
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function removeCategoryAction(input: { budgetId: string; categoryId: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await removeBudgetCategory(ctx, input);
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function recalculateAction(input: { budgetId: string; periodStart: string }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await recalculateBudget(ctx, input);
    revalidatePath(`/budgets/${input.budgetId}`);
    return {};
  });
}

export async function suggestAction(input: {
  budgetId: string;
  months: 3 | 6 | 12;
}): Promise<Result<{ suggestions: { categoryId: string; name: string; suggested: string }[] }>> {
  return guard(async () => {
    const ctx = await getContext();
    const rows = await suggestAllocations(ctx, input);
    return { suggestions: rows.map((r) => ({ categoryId: r.categoryId, name: r.name, suggested: r.suggested.toString() })) };
  });
}
