"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { addContribution, createGoal, deleteGoal, updateGoal } from "@/server/services/goals";

export type GoalResult = { error: string } | { ok: true; reached: boolean; crossed: number[] };

async function run(fn: () => Promise<{ reached: boolean; crossed: number[] } | void>): Promise<GoalResult> {
  try {
    const r = await fn();
    revalidatePath("/goals");
    return { ok: true, reached: r?.reached ?? false, crossed: r?.crossed ?? [] };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

/** Amounts arrive as minor-unit strings (the client knows the currency decimals). */
export async function createGoalAction(input: {
  name: string;
  targetAmount: string;
  deadline: string | null;
  accountId: string | null;
  currency: string;
}): Promise<GoalResult> {
  return run(async () => {
    await createGoal(await getContext(), {
      name: input.name,
      targetAmount: input.targetAmount,
      deadline: input.deadline,
      accountId: input.accountId,
      currency: input.accountId ? undefined : input.currency,
    });
  });
}

export async function contributeAction(input: { goalId: string; amount: string; date: string | null; note: string | null }): Promise<GoalResult> {
  return run(async () => {
    const r = await addContribution(await getContext(), {
      goalId: input.goalId,
      amount: input.amount,
      date: input.date ?? undefined,
      note: input.note,
    });
    return { reached: r.reached, crossed: r.crossed };
  });
}

export async function archiveGoalAction(id: string, archived: boolean): Promise<GoalResult> {
  return run(async () => {
    await updateGoal(await getContext(), { id, status: archived ? "archived" : "active" });
  });
}

export async function deleteGoalAction(id: string): Promise<GoalResult> {
  return run(async () => {
    await deleteGoal(await getContext(), { id });
  });
}
