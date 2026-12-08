"use server";

import { revalidatePath } from "next/cache";
import type { DonutSlice } from "@/components/charts";
import { toMinor } from "@/lib/money";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createProject, updateProject } from "@/server/services/projects";
import { decimalsOf } from "../budgets/dto";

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

export async function createProjectAction(input: {
  name: string;
  startDate: string;
  endDate: string;
  budget: string;
  currency: string;
  excludeFromBudgets: boolean;
}): Promise<Result<{ id: string }>> {
  return guard(async () => {
    const ctx = await getContext();
    const t = input.budget.trim().replace(",", ".");
    if (t && !/^\d+(\.\d*)?$|^\.\d+$/.test(t)) throw new BadAmount("That amount is not a number.");
    const row = await createProject(ctx, {
      name: input.name,
      startDate: input.startDate || null,
      endDate: input.endDate || null,
      budgetAmount: t ? toMinor(t, decimalsOf(input.currency)).toString() : null,
      budgetCurrency: t ? input.currency : null,
      excludeFromBudgets: input.excludeFromBudgets,
    });
    revalidatePath("/projects");
    return { id: row.id };
  });
}

export async function setExcludeAction(input: { id: string; exclude: boolean }): Promise<Result> {
  return guard(async () => {
    const ctx = await getContext();
    await updateProject(ctx, { id: input.id, excludeFromBudgets: input.exclude });
    revalidatePath(`/projects/${input.id}`);
    return {};
  });
}

/** Project spend is not drillable by subcategory. */
export async function noChildrenAction(): Promise<DonutSlice[] | null> {
  return null;
}
