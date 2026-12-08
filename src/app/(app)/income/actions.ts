"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import {
  applyAllocation,
  createAllocationRule,
  createIncomeSource,
  deleteAllocationRule,
  deleteIncomeSource,
  previewAllocation,
  reverseAllocation,
  updateAllocationRule,
  updateIncomeSource,
} from "@/server/services/income";
import { isoDecimals } from "@/app/(app)/accounts/shared";

export type ActionResult = { ok: true } | { ok: false; error: string };

export type SourceInput = Parameters<typeof createIncomeSource>[1];
export type UpdateSourceInput = Parameters<typeof updateIncomeSource>[1];
export type AllocationRuleInput = Parameters<typeof createAllocationRule>[1];
export type UpdateAllocationRuleInput = Parameters<typeof updateAllocationRule>[1];

export type PreviewDTO =
  | {
      ok: true;
      plan: {
        ruleName: string;
        currency: string;
        decimals: number;
        total: string;
        items: {
          kind: string;
          label: string;
          mode: "fixed" | "percent";
          requested: string;
          amount: string;
          capped: boolean;
          skipped: string | null;
        }[];
        unassigned: string;
      };
    }
  | { ok: false; error: string };

async function run(fn: (ctx: Awaited<ReturnType<typeof getContext>>) => Promise<unknown>, paths: string[]): Promise<ActionResult> {
  try {
    const ctx = await getContext();
    await fn(ctx);
    for (const p of paths) revalidatePath(p);
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

const PATHS = ["/income", "/budgets", "/accounts", "/dashboard"];

// Income sources

export async function createSourceAction(input: SourceInput): Promise<ActionResult> {
  return run((ctx) => createIncomeSource(ctx, input), PATHS);
}

export async function updateSourceAction(id: string, input: Omit<UpdateSourceInput, "id">): Promise<ActionResult> {
  return run((ctx) => updateIncomeSource(ctx, { id, ...input }), PATHS);
}

export async function deleteSourceAction(id: string): Promise<ActionResult> {
  return run((ctx) => deleteIncomeSource(ctx, { id }), PATHS);
}

// Allocation rules

export async function createAllocationRuleAction(input: AllocationRuleInput): Promise<ActionResult> {
  return run((ctx) => createAllocationRule(ctx, input), PATHS);
}

export async function updateAllocationRuleAction(id: string, input: Omit<UpdateAllocationRuleInput, "id">): Promise<ActionResult> {
  return run((ctx) => updateAllocationRule(ctx, { id, ...input }), PATHS);
}

export async function deleteAllocationRuleAction(id: string): Promise<ActionResult> {
  return run((ctx) => deleteAllocationRule(ctx, { id }), PATHS);
}

// Preview, apply, reverse

export async function previewAllocationAction(transactionId: string, ruleId?: string): Promise<PreviewDTO> {
  try {
    const ctx = await getContext();
    const plan = await previewAllocation(ctx, { transactionId, ruleId });
    const decimals = isoDecimals(plan.currency);
    return {
      ok: true,
      plan: {
        ruleName: plan.ruleName,
        currency: plan.currency,
        decimals,
        total: plan.total.toString(),
        items: plan.items.map((i) => ({
          kind: i.kind,
          label: i.label,
          mode: i.mode,
          requested: i.requested,
          amount: i.amount.toString(),
          capped: i.capped,
          skipped: i.skipped,
        })),
        unassigned: plan.unassigned.toString(),
      },
    };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function applyAllocationAction(transactionId: string, ruleId?: string): Promise<ActionResult> {
  return run((ctx) => applyAllocation(ctx, { transactionId, ruleId }), PATHS);
}

export async function reverseAllocationAction(transactionId: string): Promise<ActionResult> {
  return run((ctx) => reverseAllocation(ctx, { transactionId }), PATHS);
}
