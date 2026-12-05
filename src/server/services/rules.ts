import { and, asc, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { category, payee, rule, tag } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { project } from "@/db/schema/shared";
import { transaction } from "@/db/schema/transactions";
import { todayInTz } from "@/lib/dates";
import { addMonths } from "@/lib/engine/cal";
import { actionsSchema, conditionsSchema, evaluate, matchConditions, type RuleAction, type TxFacts } from "@/lib/rules/match";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

export const PREVIEW_MONTHS = 12;
export const PREVIEW_LIMIT = 200;
/** Max historical rows scanned by a preview. */
const PREVIEW_SCAN = 20000;

type RuleRow = typeof rule.$inferSelect;

const ruleName = z.string().trim().min(1).max(120);

/* ------------------------------------------------------------------ */
/* shared helpers (also used by categorize.ts)                         */
/* ------------------------------------------------------------------ */

/** Live, enabled rules in evaluation order. */
export async function loadActiveRules(tx: Tx, householdId: string): Promise<RuleRow[]> {
  return tx
    .select()
    .from(rule)
    .where(and(eq(rule.householdId, householdId), isNull(rule.deletedAt), eq(rule.enabled, true)))
    .orderBy(asc(rule.position), asc(rule.createdAt), asc(rule.id));
}

/** Build matcher facts from a transaction row plus resolved names. */
export function toFacts(
  t: { amount: bigint; accountId: string; currency: string; date: string; rawPayee: string | null },
  payeeName: string | null,
  tagNames: string[],
): TxFacts {
  return {
    payee: payeeName,
    rawPayee: t.rawPayee,
    amount: t.amount,
    accountId: t.accountId,
    currency: t.currency,
    date: t.date,
    tags: tagNames,
  };
}

async function assertAllOwned(
  tx: Tx,
  ctx: Context,
  table: typeof category | typeof tag | typeof project,
  ids: string[],
  label: string,
) {
  const want = [...new Set(ids)];
  if (want.length === 0) return;
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.householdId, ctx.householdId), isNull(table.deletedAt), inArray(table.id, want)));
  if (rows.length !== want.length) throw new NotFoundError(`${label} not found`);
}

async function validateActionRefs(tx: Tx, ctx: Context, actions: RuleAction[]) {
  const cats: string[] = [];
  const tags: string[] = [];
  const projects: string[] = [];
  for (const a of actions) {
    if (a.type === "set_category") cats.push(a.value);
    else if (a.type === "add_tags") tags.push(...a.value);
    else if (a.type === "set_project") projects.push(a.value);
  }
  await assertAllOwned(tx, ctx, category, cats, "Category");
  await assertAllOwned(tx, ctx, tag, tags, "Tag");
  await assertAllOwned(tx, ctx, project, projects, "Project");
}

async function loadRule(tx: Tx, ctx: Context, id: string): Promise<RuleRow> {
  const [row] = await tx
    .select()
    .from(rule)
    .where(and(eq(rule.id, id), eq(rule.householdId, ctx.householdId), isNull(rule.deletedAt)));
  if (!row) throw new NotFoundError("Rule not found");
  return row;
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

export const createRule = defineService({
  name: "rule.create",
  action: "rule.create",
  write: true,
  input: z.object({
    name: ruleName,
    conditions: conditionsSchema,
    actions: actionsSchema,
    enabled: z.boolean().default(true),
  }),
  async handler(ctx, input, tx, { record }) {
    await validateActionRefs(tx, ctx, input.actions);
    const [max] = await tx
      .select({ m: sql<number>`coalesce(max(${rule.position}), -1)::int` })
      .from(rule)
      .where(and(eq(rule.householdId, ctx.householdId), isNull(rule.deletedAt)));
    const [row] = await tx
      .insert(rule)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        position: (max?.m ?? -1) + 1,
        enabled: input.enabled,
        conditions: input.conditions,
        actions: input.actions,
      })
      .returning();
    await record("rule", row.id, "create", null, row);
    return row;
  },
});

export const updateRule = defineService({
  name: "rule.update",
  action: "rule.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: ruleName.optional(),
    conditions: conditionsSchema.optional(),
    actions: actionsSchema.optional(),
    enabled: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadRule(tx, ctx, input.id);
    if (input.actions) await validateActionRefs(tx, ctx, input.actions);
    const set: Partial<typeof rule.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) set.name = input.name;
    if (input.conditions !== undefined) set.conditions = input.conditions;
    if (input.actions !== undefined) set.actions = input.actions;
    if (input.enabled !== undefined) set.enabled = input.enabled;
    const [after] = await tx
      .update(rule)
      .set(set)
      .where(and(eq(rule.id, input.id), eq(rule.householdId, ctx.householdId)))
      .returning();
    await record("rule", input.id, "update", before, after);
    return after!;
  },
});

export const setRuleEnabled = defineService({
  name: "rule.setEnabled",
  action: "rule.update",
  write: true,
  input: z.object({ id: z.uuid(), enabled: z.boolean() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadRule(tx, ctx, input.id);
    const [after] = await tx
      .update(rule)
      .set({ enabled: input.enabled, updatedAt: new Date() })
      .where(and(eq(rule.id, input.id), eq(rule.householdId, ctx.householdId)))
      .returning();
    await record("rule", input.id, "update", before, after);
    return after!;
  },
});

export const deleteRule = defineService({
  name: "rule.delete",
  action: "rule.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadRule(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(rule)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(rule.id, input.id), eq(rule.householdId, ctx.householdId)))
      .returning();
    await record("rule", input.id, "delete", before, after);
    return after!;
  },
});

export const listRules = defineService({
  name: "rule.list",
  action: "rule.read",
  write: false,
  input: z.object({}).default({}),
  async handler(ctx, _input, tx) {
    return tx
      .select()
      .from(rule)
      .where(and(eq(rule.householdId, ctx.householdId), isNull(rule.deletedAt)))
      .orderBy(asc(rule.position), asc(rule.createdAt), asc(rule.id));
  },
});

/** `ids` lists rules in the new order. Rules not listed keep their relative order after the listed ones. */
export const reorderRules = defineService({
  name: "rule.reorder",
  action: "rule.update",
  write: true,
  input: z.object({ ids: z.array(z.uuid()).min(1).max(1000) }),
  async handler(ctx, input, tx, { record }) {
    if (new Set(input.ids).size !== input.ids.length) throw new ValidationError("Duplicate rule id");
    const all = await tx
      .select()
      .from(rule)
      .where(and(eq(rule.householdId, ctx.householdId), isNull(rule.deletedAt)))
      .orderBy(asc(rule.position), asc(rule.createdAt), asc(rule.id));
    const byId = new Map(all.map((r) => [r.id, r]));
    for (const id of input.ids) if (!byId.has(id)) throw new NotFoundError("Rule not found");
    const order = [...input.ids, ...all.filter((r) => !input.ids.includes(r.id)).map((r) => r.id)];
    const out: RuleRow[] = [];
    for (let i = 0; i < order.length; i++) {
      const before = byId.get(order[i])!;
      if (before.position === i) {
        out.push(before);
        continue;
      }
      const [after] = await tx
        .update(rule)
        .set({ position: i, updatedAt: new Date() })
        .where(and(eq(rule.id, before.id), eq(rule.householdId, ctx.householdId)))
        .returning();
      await record("rule", before.id, "update", before, after);
      out.push(after!);
    }
    return out;
  },
});

/* ------------------------------------------------------------------ */
/* preview                                                             */
/* ------------------------------------------------------------------ */

/** Test conditions against the last 12 months without saving. */
export const previewRule = defineService({
  name: "rule.preview",
  action: "rule.read",
  write: false,
  input: z.object({ conditions: conditionsSchema, limit: z.number().int().min(1).max(PREVIEW_LIMIT).default(PREVIEW_LIMIT) }),
  async handler(ctx, input, tx) {
    const [h] = await tx.select({ tz: household.timezone }).from(household).where(eq(household.id, ctx.householdId));
    if (!h) throw new NotFoundError("Household not found");
    const since = addMonths(todayInTz(h.tz), -PREVIEW_MONTHS);

    const rows = await tx
      .select({
        id: transaction.id,
        date: transaction.date,
        amount: transaction.amount,
        currency: transaction.currency,
        accountId: transaction.accountId,
        rawPayee: transaction.rawPayee,
        payeeName: payee.name,
        categorizationSource: transaction.categorizationSource,
        tagNames: sql<string[]>`coalesce((select array_agg(${tag.name}) from transaction_tag tt join tag on tag.id = tt.tag_id where tt.transaction_id = ${transaction.id}), '{}')`,
      })
      .from(transaction)
      .leftJoin(payee, eq(payee.id, transaction.payeeId))
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          ne(transaction.type, "transfer"),
          gte(transaction.date, since),
        ),
      )
      .orderBy(desc(transaction.date), desc(transaction.id))
      .limit(PREVIEW_SCAN);

    const matches = [];
    let count = 0;
    for (const r of rows) {
      const facts = toFacts(r, r.payeeName, r.tagNames ?? []);
      if (!matchConditions(input.conditions, facts)) continue;
      count++;
      if (matches.length < input.limit) {
        matches.push({
          id: r.id,
          date: r.date,
          amount: r.amount,
          currency: r.currency,
          accountId: r.accountId,
          payee: r.payeeName,
          rawPayee: r.rawPayee,
        });
      }
    }
    return { count, scanned: rows.length, since, transactions: matches };
  },
});

export { evaluate };
