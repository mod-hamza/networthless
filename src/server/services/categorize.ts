import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { category, categorizationFeedback, payee, tag } from "@/db/schema/categorization";
import { project } from "@/db/schema/shared";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import { evaluate, type RuleAction, type TxFacts } from "@/lib/rules/match";
import { featuresFor, LEARNED_THRESHOLD, scoreLearned, SUGGEST_RULE_COUNT } from "@/lib/rules/learn";
import type { Context } from "../context";
import { NotFoundError } from "../errors";
import { defineService, type Helpers } from "../service";
import { invalidateBudgetSnapshots } from "./budgets";
import { resolvePayee } from "./payees";
import { loadActiveRules, toFacts } from "./rules";

export { LEARNED_THRESHOLD, SUGGEST_RULE_COUNT };

export type CategorizeFacts = TxFacts & { payeeId?: string | null };

export type CategorizeSource = "rule" | "learned" | "llm" | "none";

export type CategorizeResult = {
  categoryId: string | null;
  source: CategorizeSource;
  confidence: number;
  /** All actions of the matched rule (set_category included). */
  actions: RuleAction[];
  ruleId: string | null;
  /** Learned mapping below the auto-apply threshold: shown as a suggestion, not applied. */
  suggestedCategoryId: string | null;
};

export type CategorizeOptions = {
  /** Auto-apply learned mapping when confidence is strictly above this. */
  threshold?: number;
  now?: Date;
};

/* ------------------------------------------------------------------ */
/* LLM hook (later phase)                                              */
/* ------------------------------------------------------------------ */

export type LlmCategorizer = (args: { ctx: Context; facts: CategorizeFacts }) => Promise<{ categoryId: string; confidence: number } | null>;

const defaultLlmHook: LlmCategorizer = async () => null;
let llmHook: LlmCategorizer = defaultLlmHook;

/** Install the LLM step. Pass null to restore the default (always null). */
export function setLlmHook(fn: LlmCategorizer | null): void {
  llmHook = fn ?? defaultLlmHook;
}

/* ------------------------------------------------------------------ */
/* pipeline                                                            */
/* ------------------------------------------------------------------ */

async function liveCategory(tx: Tx, householdId: string, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: category.id })
    .from(category)
    .where(and(eq(category.id, id), eq(category.householdId, householdId), isNull(category.deletedAt), eq(category.archived, false)));
  return !!row;
}

/**
 * Ordered pipeline, first confident match wins: rules, learned mapping, LLM hook.
 * Pure read; applying the result is up to the caller.
 */
export async function categorize(tx: Tx, ctx: Context, facts: CategorizeFacts, opts: CategorizeOptions = {}): Promise<CategorizeResult> {
  const threshold = opts.threshold ?? LEARNED_THRESHOLD;
  const result: CategorizeResult = {
    categoryId: null,
    source: "none",
    confidence: 0,
    actions: [],
    ruleId: null,
    suggestedCategoryId: null,
  };

  // 1. rules
  const rules = await loadActiveRules(tx, ctx.householdId);
  const hit = evaluate(rules, facts);
  if (hit) {
    result.actions = hit.actions;
    result.ruleId = hit.ruleId;
    const setCat = hit.actions.find((a) => a.type === "set_category");
    if (setCat && setCat.type === "set_category" && (await liveCategory(tx, ctx.householdId, setCat.value))) {
      result.categoryId = setCat.value;
      result.source = "rule";
      result.confidence = 1;
      return result;
    }
  }

  // 2. learned mapping
  const features = featuresFor({ payeeId: facts.payeeId, rawPayee: facts.rawPayee, payeeName: facts.payee });
  if (features.length) {
    const rows = await tx
      .select({
        feature: categorizationFeedback.feature,
        categoryId: categorizationFeedback.categoryId,
        count: categorizationFeedback.count,
        lastCorrectedAt: categorizationFeedback.lastCorrectedAt,
      })
      .from(categorizationFeedback)
      .innerJoin(category, eq(category.id, categorizationFeedback.categoryId))
      .where(
        and(
          eq(categorizationFeedback.householdId, ctx.householdId),
          inArray(categorizationFeedback.feature, features),
          eq(category.householdId, ctx.householdId),
          isNull(category.deletedAt),
          eq(category.archived, false),
        ),
      );
    const best = scoreLearned(rows, opts.now);
    if (best) {
      if (best.confidence > threshold) {
        result.categoryId = best.categoryId;
        result.source = "learned";
        result.confidence = best.confidence;
        return result;
      }
      result.suggestedCategoryId = best.categoryId;
      result.confidence = best.confidence;
    }
  }

  // 3. LLM (later phase)
  const guess = await llmHook({ ctx, facts });
  if (guess && (await liveCategory(tx, ctx.householdId, guess.categoryId))) {
    result.categoryId = guess.categoryId;
    result.source = "llm";
    result.confidence = guess.confidence;
    result.suggestedCategoryId = null;
    return result;
  }

  if (result.suggestedCategoryId) result.source = "learned";
  return result;
}

/* ------------------------------------------------------------------ */
/* corrections                                                         */
/* ------------------------------------------------------------------ */

async function loadTx(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select({ t: transaction, payeeName: payee.name })
    .from(transaction)
    .leftJoin(payee, eq(payee.id, transaction.payeeId))
    .where(and(eq(transaction.id, id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
  if (!row) throw new NotFoundError("Transaction not found");
  return row;
}

/**
 * Record that the user put this transaction in this category. Does not edit the transaction.
 * suggestRule is true once the same payee/token was corrected to the same category 3 times.
 */
export async function recordCorrectionTx(
  tx: Tx,
  ctx: Context,
  record: Helpers["record"],
  input: { transactionId: string; categoryId: string },
) {
  const { t, payeeName } = await loadTx(tx, ctx, input.transactionId);
  if (!(await liveCategory(tx, ctx.householdId, input.categoryId))) throw new NotFoundError("Category not found");
  const features = featuresFor({ payeeId: t.payeeId, rawPayee: t.rawPayee, payeeName });
  let primaryCount = 0;
  const now = new Date();
  for (const [i, feature] of features.entries()) {
    const [before] = await tx
      .select()
      .from(categorizationFeedback)
      .where(
        and(
          eq(categorizationFeedback.householdId, ctx.householdId),
          eq(categorizationFeedback.feature, feature),
          eq(categorizationFeedback.categoryId, input.categoryId),
        ),
      );
    const [row] = await tx
      .insert(categorizationFeedback)
      .values({
        householdId: ctx.householdId,
        payeeId: t.payeeId,
        feature,
        categoryId: input.categoryId,
        count: 1,
        lastCorrectedAt: now,
      })
      .onConflictDoUpdate({
        target: [categorizationFeedback.householdId, categorizationFeedback.feature, categorizationFeedback.categoryId],
        set: {
          count: sql`${categorizationFeedback.count} + 1`,
          lastCorrectedAt: now,
          updatedAt: now,
          payeeId: t.payeeId,
        },
      })
      .returning();
    await record("categorization_feedback", row.id, before ? "update" : "create", before ?? null, row);
    if (i === 0) primaryCount = row.count;
  }
  return {
    suggestRule: primaryCount >= SUGGEST_RULE_COUNT,
    count: primaryCount,
    feature: features[0] ?? null,
    payeeId: t.payeeId,
    categoryId: input.categoryId,
  };
}

export const recordCorrection = defineService({
  name: "categorization.recordCorrection",
  action: "transaction.update",
  write: true,
  input: z.object({ transactionId: z.uuid(), categoryId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    return recordCorrectionTx(tx, ctx, record, input);
  },
});

/* ------------------------------------------------------------------ */
/* apply to a stored transaction                                       */
/* ------------------------------------------------------------------ */

async function snapshot(tx: Tx, ctx: Context, id: string) {
  const [t] = await tx.select().from(transaction).where(and(eq(transaction.id, id), eq(transaction.householdId, ctx.householdId)));
  const splits = await tx
    .select()
    .from(transactionSplit)
    .where(and(eq(transactionSplit.transactionId, id), eq(transactionSplit.householdId, ctx.householdId)));
  const tags = await tx
    .select({ tagId: transactionTag.tagId })
    .from(transactionTag)
    .where(and(eq(transactionTag.transactionId, id), eq(transactionTag.householdId, ctx.householdId)));
  return { ...t, splits, tagIds: tags.map((x) => x.tagId).sort() };
}

/** Run the categorization pipeline for one stored transaction and write the outcome. */
export const applyRulesToTransaction = defineService({
  name: "categorization.apply",
  action: "transaction.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    /** Re-categorize even if the user set the category by hand. */
    force: z.boolean().default(false),
  }),
  async handler(ctx, input, tx, { record }) {
    const { t, payeeName } = await loadTx(tx, ctx, input.id);
    if (t.type === "transfer") return { result: null, applied: [] as string[], skipped: "transfer" as const };
    if (t.categorizationSource === "manual" && !input.force) {
      return { result: null, applied: [] as string[], skipped: "manual" as const };
    }

    const tagRows = await tx
      .select({ name: tag.name })
      .from(transactionTag)
      .innerJoin(tag, eq(tag.id, transactionTag.tagId))
      .where(and(eq(transactionTag.householdId, ctx.householdId), eq(transactionTag.transactionId, t.id)));
    const facts: CategorizeFacts = { ...toFacts(t, payeeName, tagRows.map((r) => r.name)), payeeId: t.payeeId };
    const result = await categorize(tx, ctx, facts);

    const before = await snapshot(tx, ctx, t.id);
    const applied: string[] = [];
    const set: Partial<typeof transaction.$inferInsert> = {};
    const customFields: Record<string, unknown> = { ...(t.customFields ?? {}) };
    let customChanged = false;
    let categoryChanged = false;

    if (result.categoryId) {
      const splits = before.splits;
      if (splits.length === 1) {
        if (splits[0].categoryId !== result.categoryId) {
          await tx
            .update(transactionSplit)
            .set({ categoryId: result.categoryId, updatedAt: new Date() })
            .where(and(eq(transactionSplit.id, splits[0].id), eq(transactionSplit.householdId, ctx.householdId)));
          categoryChanged = true;
        }
        set.categorizationSource = result.source === "none" ? null : result.source;
        set.categorizationConfidence = result.confidence;
        applied.push("set_category");
      }
    }

    for (const a of result.actions) {
      switch (a.type) {
        case "set_category":
          break; // handled above
        case "add_tags": {
          const live = await tx
            .select({ id: tag.id })
            .from(tag)
            .where(and(eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt), inArray(tag.id, a.value)));
          if (live.length) {
            await tx
              .insert(transactionTag)
              .values(live.map((x) => ({ householdId: ctx.householdId, transactionId: t.id, tagId: x.id })))
              .onConflictDoNothing();
            applied.push("add_tags");
          }
          break;
        }
        case "set_payee": {
          let p = await resolvePayee(tx, ctx.householdId, a.value);
          if (!p) {
            [p] = await tx.insert(payee).values({ householdId: ctx.householdId, name: a.value }).returning();
            await record("payee", p.id, "create", null, p);
          }
          set.payeeId = p.id;
          applied.push("set_payee");
          break;
        }
        case "set_project": {
          const [p] = await tx
            .select({ id: project.id })
            .from(project)
            .where(and(eq(project.id, a.value), eq(project.householdId, ctx.householdId), isNull(project.deletedAt)));
          if (p) {
            set.projectId = p.id;
            applied.push("set_project");
          }
          break;
        }
        case "mark_reviewed":
          if (a.value) {
            customFields.reviewed = true;
            customChanged = true;
            applied.push("mark_reviewed");
          }
          break;
        case "link_loan_payment": {
          const [acct] = await tx
            .select({ id: account.id })
            .from(account)
            .where(and(eq(account.id, a.value), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
          if (acct) {
            customFields.loan_payment_account_id = acct.id;
            customChanged = true;
            applied.push("link_loan_payment");
          }
          break;
        }
      }
    }

    if (customChanged) set.customFields = customFields;
    if (applied.length === 0) return { result, applied, skipped: null };

    set.updatedAt = new Date();
    await tx
      .update(transaction)
      .set(set)
      .where(and(eq(transaction.id, t.id), eq(transaction.householdId, ctx.householdId)));
    const after = await snapshot(tx, ctx, t.id);
    await record("transaction", t.id, "update", before, after);
    if (categoryChanged) await invalidateBudgetSnapshots(tx, ctx.householdId, t.date);
    return { result, applied, skipped: null };
  },
});
