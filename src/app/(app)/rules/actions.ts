"use server";

import { revalidatePath } from "next/cache";
import type { RuleAction, RuleConditions } from "@/lib/rules/match";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createRule, deleteRule, previewRule, reorderRules, setRuleEnabled, updateRule } from "@/server/services/rules";
import { isoDecimals } from "@/app/(app)/accounts/shared";

export type ActionResult = { ok: true } | { ok: false; error: string };

export type RuleInput = { name: string; enabled: boolean; conditions: RuleConditions; actions: RuleAction[] };

export type PreviewResult =
  | {
      ok: true;
      count: number;
      scanned: number;
      since: string;
      transactions: {
        id: string;
        date: string;
        amount: string;
        currency: string;
        decimals: number;
        payee: string | null;
        rawPayee: string | null;
      }[];
    }
  | { ok: false; error: string };

async function run(fn: (ctx: Awaited<ReturnType<typeof getContext>>) => Promise<unknown>): Promise<ActionResult> {
  try {
    const ctx = await getContext();
    await fn(ctx);
    revalidatePath("/rules");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function createRuleAction(input: RuleInput): Promise<ActionResult> {
  return run((ctx) => createRule(ctx, input));
}

export async function updateRuleAction(id: string, input: RuleInput): Promise<ActionResult> {
  return run((ctx) => updateRule(ctx, { id, ...input }));
}

export async function setRuleEnabledAction(id: string, enabled: boolean): Promise<ActionResult> {
  return run((ctx) => setRuleEnabled(ctx, { id, enabled }));
}

export async function deleteRuleAction(id: string): Promise<ActionResult> {
  return run((ctx) => deleteRule(ctx, { id }));
}

export async function reorderRulesAction(ids: string[]): Promise<ActionResult> {
  return run((ctx) => reorderRules(ctx, { ids }));
}

/** Test conditions against the last 12 months. Writes nothing. Amounts go back as strings. */
export async function previewRuleAction(conditions: RuleConditions): Promise<PreviewResult> {
  try {
    const ctx = await getContext();
    const res = await previewRule(ctx, { conditions, limit: 20 });
    return {
      ok: true,
      count: res.count,
      scanned: res.scanned,
      since: res.since,
      transactions: res.transactions.map((t) => ({
        id: t.id,
        date: t.date,
        amount: t.amount.toString(),
        currency: t.currency,
        decimals: isoDecimals(t.currency),
        payee: t.payee,
        rawPayee: t.rawPayee,
      })),
    };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
