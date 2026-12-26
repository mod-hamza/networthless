import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { category, payee, payeeAlias, tag } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { project } from "@/db/schema/shared";
import {
  TRANSACTION_STATUSES,
  transaction,
  transactionSplit,
  transactionTag,
} from "@/db/schema/transactions";
import type { Context } from "../context";
import { resolveRate, toBase } from "../fx-lookup";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { invalidateBudgetSnapshots } from "./budgets";
import { categorize, recordCorrectionTx } from "./categorize";
import { checkDuplicates } from "./duplicates";

/* ------------------------------------------------------------------ */
/* shared zod bits                                                     */
/* ------------------------------------------------------------------ */

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Invalid date");

/** Signed minor-unit amount as bigint. Accepts bigint, integer number, or integer string. */
const minorIn = z.union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")]).transform((v) => BigInt(v));
/** Same, but kept as a string so it survives JSON (saved views). */
const minorStr = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")])
  .transform((v) => v.toString());
const positiveMinor = minorIn.refine((v) => v > 0n, "Amount must be positive");
const rateStr = z
  .string()
  .regex(/^\d+(\.\d+)?$/, "Rate must be a positive decimal")
  .refine((v) => Number(v) > 0, "Rate must be greater than zero");

const statusEnum = z.enum(TRANSACTION_STATUSES);

export const transactionFilterSchema = z.object({
  dateFrom: dateStr.optional(),
  dateTo: dateStr.optional(),
  accountIds: z.array(z.uuid()).max(200).optional(),
  categoryIds: z.array(z.uuid()).max(200).optional(),
  payeeIds: z.array(z.uuid()).max(200).optional(),
  tagIds: z.array(z.uuid()).max(200).optional(),
  projectId: z.uuid().optional(),
  /** Magnitude filter on |amount in base currency|, minor units. */
  amountMin: minorStr.optional(),
  amountMax: minorStr.optional(),
  status: z
    .union([statusEnum, z.array(statusEnum).min(1)])
    .transform((v) => (Array.isArray(v) ? v : [v]))
    .optional(),
  text: z.string().trim().min(1).max(200).optional(),
  includeDrafts: z.boolean().default(false),
});
export type TransactionFilter = z.output<typeof transactionFilterSchema>;

/* ------------------------------------------------------------------ */
/* internal helpers                                                    */
/* ------------------------------------------------------------------ */

type Row = typeof transaction.$inferSelect;
type SplitRow = typeof transactionSplit.$inferSelect;

/** Agents never see rows on accounts with agent_visible = false. */
function agentTxFilter(ctx: Context): SQL | undefined {
  if (ctx.actor !== "agent") return undefined;
  return sql`${transaction.accountId} in (select ${account.id} from ${account} where ${account.householdId} = ${ctx.householdId} and ${account.agentVisible} = true)`;
}

async function loadAccount(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(account)
    .where(
      and(
        eq(account.id, id),
        eq(account.householdId, ctx.householdId),
        isNull(account.deletedAt),
        ctx.actor === "agent" ? eq(account.agentVisible, true) : undefined,
      ),
    );
  if (!row) throw new NotFoundError("Account not found");
  return row;
}

type OwnedTable = typeof category | typeof tag | typeof payee | typeof project;
async function assertOwned(tx: Tx, ctx: Context, table: OwnedTable, ids: (string | null | undefined)[], label: string) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return;
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.householdId, ctx.householdId), isNull(table.deletedAt), inArray(table.id, want)));
  if (rows.length !== want.length) throw new NotFoundError(`${label} not found`);
}

async function baseCurrencyOf(tx: Tx, ctx: Context): Promise<string> {
  const [h] = await tx.select({ c: household.baseCurrency }).from(household).where(eq(household.id, ctx.householdId));
  if (!h) throw new NotFoundError("Household not found");
  return h.c;
}

type Fx = { rate: string; date: string | null; source: "auto" | "manual" };
async function computeFx(
  tx: Tx,
  p: { householdId: string; currency: string; base: string; date: string; manualRate?: string | null },
): Promise<Fx> {
  if (p.manualRate && p.currency !== p.base) return { rate: p.manualRate, date: p.date, source: "manual" };
  const r = await resolveRate(tx, { from: p.currency, to: p.base, date: p.date, householdId: p.householdId });
  return { rate: r.rate, date: r.rateDate, source: "auto" };
}

/** Splits that point at an "exclude from budgets" project never count toward budgets. */
async function applyProjectExclusion(tx: Tx, ctx: Context, splits: SplitIn[]) {
  const ids = [...new Set(splits.map((s) => s.projectId).filter((x): x is string => !!x))];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: project.id })
    .from(project)
    .where(
      and(
        eq(project.householdId, ctx.householdId),
        isNull(project.deletedAt),
        eq(project.excludeFromBudgets, true),
        inArray(project.id, ids),
      ),
    );
  const excluded = new Set(rows.map((r) => r.id));
  for (const s of splits) if (s.projectId && excluded.has(s.projectId)) s.excludeFromBudget = true;
}

/** Resolve tag names (optional leading #) to live tag ids, creating missing ones. */
async function resolveTagNames(tx: Tx, ctx: Context, helpers: Helpers, names: string[]): Promise<string[]> {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.replace(/^#+/, "").trim().slice(0, 40);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const [existing] = await tx
      .select({ id: tag.id })
      .from(tag)
      .where(and(eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt), sql`lower(${tag.name}) = ${key}`))
      .limit(1);
    if (existing) {
      ids.push(existing.id);
      continue;
    }
    const [created] = await tx.insert(tag).values({ householdId: ctx.householdId, name }).returning();
    await helpers.record("tag", created.id, "create", null, created);
    ids.push(created.id);
  }
  return ids;
}

type SplitIn = {
  categoryId: string | null;
  amount: bigint;
  note: string | null;
  projectId: string | null;
  excludeFromBudget: boolean;
};

function checkSplitSum(splits: SplitIn[], total: bigint) {
  if (splits.length === 0) throw new ValidationError("At least one split is required");
  const sum = splits.reduce((a, s) => a + s.amount, 0n);
  if (sum !== total) throw new ValidationError("Splits must sum to the transaction amount");
}

async function insertSplits(
  tx: Tx,
  ctx: Context,
  transactionId: string,
  splits: SplitIn[],
  total: bigint,
  currency: string,
  base: string,
  rate: string,
) {
  const totalBase = await toBase(total, currency, base, rate, tx);
  let used = 0n;
  const rows = [];
  for (let i = 0; i < splits.length; i++) {
    const s = splits[i];
    const isLast = i === splits.length - 1;
    const b = isLast ? totalBase - used : await toBase(s.amount, currency, base, rate, tx);
    used += b;
    rows.push({
      householdId: ctx.householdId,
      transactionId,
      categoryId: s.categoryId,
      amount: s.amount,
      amountBase: b,
      note: s.note,
      projectId: s.projectId,
      excludeFromBudget: s.excludeFromBudget,
    });
  }
  await tx.insert(transactionSplit).values(rows);
  return totalBase;
}

async function resolvePayee(
  tx: Tx,
  ctx: Context,
  helpers: Helpers,
  p: { payeeId?: string | null; payeeName?: string },
): Promise<string | null | undefined> {
  if (p.payeeId !== undefined) {
    if (p.payeeId === null) return null;
    await assertOwned(tx, ctx, payee, [p.payeeId], "Payee");
    return p.payeeId;
  }
  if (p.payeeName === undefined) return undefined;
  const name = p.payeeName;
  const [existing] = await tx
    .select({ id: payee.id })
    .from(payee)
    .where(and(eq(payee.householdId, ctx.householdId), isNull(payee.deletedAt), sql`lower(${payee.name}) = lower(${name})`))
    .limit(1);
  if (existing) return existing.id;
  const [viaAlias] = await tx
    .select({ id: payeeAlias.payeeId })
    .from(payeeAlias)
    .innerJoin(payee, eq(payee.id, payeeAlias.payeeId))
    .where(
      and(
        eq(payeeAlias.householdId, ctx.householdId),
        isNull(payee.deletedAt),
        sql`lower(${payeeAlias.alias}) = lower(${name})`,
      ),
    )
    .limit(1);
  if (viaAlias) return viaAlias.id;
  const [created] = await tx.insert(payee).values({ householdId: ctx.householdId, name }).returning();
  await helpers.record("payee", created.id, "create", null, created);
  return created.id;
}

async function setTags(tx: Tx, ctx: Context, transactionId: string, tagIds: string[], replace: boolean) {
  const ids = [...new Set(tagIds)];
  await assertOwned(tx, ctx, tag, ids, "Tag");
  if (replace) {
    await tx
      .delete(transactionTag)
      .where(and(eq(transactionTag.householdId, ctx.householdId), eq(transactionTag.transactionId, transactionId)));
  }
  if (ids.length) {
    await tx
      .insert(transactionTag)
      .values(ids.map((tagId) => ({ householdId: ctx.householdId, transactionId, tagId })))
      .onConflictDoNothing();
  }
}

/** Full transaction with splits, tags, payee name and linked items. */
async function loadFull(tx: Tx, ctx: Context, id: string, opts: { deleted?: boolean } = {}) {
  const [row] = await tx
    .select({ t: transaction, payeeName: payee.name })
    .from(transaction)
    .leftJoin(payee, eq(payee.id, transaction.payeeId))
    .where(
      and(
        eq(transaction.id, id),
        eq(transaction.householdId, ctx.householdId),
        opts.deleted ? isNotNull(transaction.deletedAt) : isNull(transaction.deletedAt),
        agentTxFilter(ctx),
      ),
    );
  if (!row) throw new NotFoundError("Transaction not found");
  const t = row.t;
  const splits = await tx
    .select()
    .from(transactionSplit)
    .where(and(eq(transactionSplit.householdId, ctx.householdId), eq(transactionSplit.transactionId, id)))
    .orderBy(asc(transactionSplit.id));
  const tags = await tx
    .select({ id: tag.id, name: tag.name, color: tag.color })
    .from(transactionTag)
    .innerJoin(tag, eq(tag.id, transactionTag.tagId))
    .where(and(eq(transactionTag.householdId, ctx.householdId), eq(transactionTag.transactionId, id)));

  const live = (extra: SQL | undefined) =>
    and(eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt), agentTxFilter(ctx), extra);
  const transferLegs = t.transferId
    ? await tx.select().from(transaction).where(live(and(eq(transaction.transferId, t.transferId), ne(transaction.id, id))))
    : [];
  const fees = await tx.select().from(transaction).where(live(eq(transaction.linkedToTransactionId, id)));
  const refunds = await tx.select().from(transaction).where(live(eq(transaction.refundOfTransactionId, id)));
  const linkedTo = t.linkedToTransactionId
    ? (await tx.select().from(transaction).where(live(eq(transaction.id, t.linkedToTransactionId))))[0] ?? null
    : null;
  const refundOf = t.refundOfTransactionId
    ? (await tx.select().from(transaction).where(live(eq(transaction.id, t.refundOfTransactionId))))[0] ?? null
    : null;

  return { ...t, payeeName: row.payeeName ?? null, splits, tags, linked: { transferLegs, fees, refunds, linkedTo, refundOf } };
}

type NewTx = {
  account: typeof account.$inferSelect;
  date: string;
  amount: bigint;
  type: Row["type"];
  status: Row["status"];
  payeeId: string | null;
  rawPayee: string | null;
  notes: string | null;
  projectId: string | null;
  transferId?: string | null;
  linkedToTransactionId?: string | null;
  refundOfTransactionId?: string | null;
  reimbursable?: boolean;
  customFields?: Record<string, unknown>;
  fx: Fx;
  base: string;
  splits: SplitIn[];
  tagIds: string[];
  categorizationSource?: Row["categorizationSource"];
  categorizationConfidence?: number | null;
};

async function insertTransaction(tx: Tx, ctx: Context, helpers: Helpers, n: NewTx): Promise<string> {
  checkSplitSum(n.splits, n.amount);
  const amountBase = await toBase(n.amount, n.account.currency, n.base, n.fx.rate, tx);
  const [row] = await tx
    .insert(transaction)
    .values({
      householdId: ctx.householdId,
      accountId: n.account.id,
      date: n.date,
      amount: n.amount,
      currency: n.account.currency,
      amountBase,
      fxRate: n.fx.rate,
      fxRateDate: n.fx.date,
      fxRateSource: n.fx.source,
      type: n.type,
      status: n.status,
      payeeId: n.payeeId,
      rawPayee: n.rawPayee,
      notes: n.notes,
      projectId: n.projectId,
      transferId: n.transferId ?? null,
      linkedToTransactionId: n.linkedToTransactionId ?? null,
      refundOfTransactionId: n.refundOfTransactionId ?? null,
      reimbursable: n.reimbursable ?? false,
      reimbursementStatus: n.reimbursable ? "expected" : "none",
      customFields: n.customFields ?? {},
      categorizationSource: n.categorizationSource ?? null,
      categorizationConfidence: n.categorizationConfidence ?? null,
    })
    .returning();
  await insertSplits(tx, ctx, row.id, n.splits, n.amount, n.account.currency, n.base, n.fx.rate);
  if (n.tagIds.length) await setTags(tx, ctx, row.id, n.tagIds, false);
  const full = await loadFull(tx, ctx, row.id);
  await helpers.record("transaction", row.id, "create", null, full);
  await invalidateBudgetSnapshots(tx, ctx.householdId, n.date);
  return row.id;
}

/** Row plus its transfer siblings and linked fees, filtered by deleted state. */
async function collectGroup(tx: Tx, ctx: Context, row: Row, deleted: boolean): Promise<Row[]> {
  const state = deleted ? isNotNull(transaction.deletedAt) : isNull(transaction.deletedAt);
  const base = and(eq(transaction.householdId, ctx.householdId), state);
  const found = new Map<string, Row>([[row.id, row]]);
  if (row.transferId) {
    const sibs = await tx.select().from(transaction).where(and(base, eq(transaction.transferId, row.transferId)));
    for (const s of sibs) found.set(s.id, s);
  }
  const fees = await tx
    .select()
    .from(transaction)
    .where(and(base, inArray(transaction.linkedToTransactionId, [...found.keys()])));
  for (const f of fees) found.set(f.id, f);
  return [...found.values()];
}

async function softDeleteRows(tx: Tx, ctx: Context, helpers: Helpers, rows: Row[]) {
  const now = new Date();
  for (const before of rows) {
    const [after] = await tx
      .update(transaction)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(transaction.id, before.id), eq(transaction.householdId, ctx.householdId)))
      .returning();
    await helpers.record("transaction", before.id, "delete", before, after);
  }
  await invalidateFrom(tx, ctx, rows);
}

/** Drop budget snapshots from the earliest affected transaction date. */
async function invalidateFrom(tx: Tx, ctx: Context, rows: { date: string }[], extra: string[] = []) {
  const dates = [...rows.map((r) => r.date), ...extra];
  if (dates.length === 0) return;
  await invalidateBudgetSnapshots(tx, ctx.householdId, dates.reduce((a, b) => (a < b ? a : b)));
}

/* ------------------------------------------------------------------ */
/* create / update / delete / restore / get                            */
/* ------------------------------------------------------------------ */

const splitInput = z.object({
  categoryId: z.uuid().nullable().optional(),
  amount: minorIn,
  note: z.string().trim().max(500).nullable().optional(),
  projectId: z.uuid().nullable().optional(),
  excludeFromBudget: z.boolean().optional(),
});

const txFields = {
  payeeId: z.uuid().nullable().optional(),
  payeeName: z.string().trim().min(1).max(120).optional(),
  rawPayee: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  projectId: z.uuid().nullable().optional(),
  tagIds: z.array(z.uuid()).max(50).optional(),
  reimbursable: z.boolean().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
};

export const createTransaction = defineService({
  name: "transaction.create",
  action: "transaction.create",
  write: true,
  input: z.object({
    accountId: z.uuid(),
    date: dateStr,
    /** Signed minor units in the account currency. */
    amount: minorIn,
    type: z.enum(["expense", "income"]).optional(),
    status: statusEnum.default("cleared"),
    categoryId: z.uuid().nullable().optional(),
    splits: z.array(splitInput).min(1).max(100).optional(),
    /** Manual FX override (units of base per 1 unit of account currency). */
    fxRate: rateStr.optional(),
    /** Tags by name (quick-add #tags); missing ones are created. */
    tagNames: z.array(z.string().trim().min(1).max(41)).max(50).optional(),
    ...txFields,
  }),
  async handler(ctx, input, tx, helpers) {
    if (input.splits && input.categoryId !== undefined) {
      throw new ValidationError("Pass either categoryId or splits, not both");
    }
    const acct = await loadAccount(tx, ctx, input.accountId);
    const base = await baseCurrencyOf(tx, ctx);
    const payeeId = await resolvePayee(tx, ctx, helpers, input);
    const splits: SplitIn[] = input.splits
      ? input.splits.map((s) => ({
          categoryId: s.categoryId ?? null,
          amount: s.amount,
          note: s.note ?? null,
          projectId: s.projectId ?? input.projectId ?? null,
          excludeFromBudget: s.excludeFromBudget ?? false,
        }))
      : [
          {
            categoryId: input.categoryId ?? null,
            amount: input.amount,
            note: null,
            projectId: input.projectId ?? null,
            excludeFromBudget: false,
          },
        ];
    checkSplitSum(splits, input.amount);
    await assertOwned(tx, ctx, category, splits.map((s) => s.categoryId), "Category");
    await assertOwned(tx, ctx, project, [input.projectId, ...splits.map((s) => s.projectId)], "Project");
    await applyProjectExclusion(tx, ctx, splits);
    const tagIds = [...(input.tagIds ?? []), ...(await resolveTagNames(tx, ctx, helpers, input.tagNames ?? []))];

    let catSource: Row["categorizationSource"] = null;
    let catConfidence: number | null = null;
    if (!input.splits) {
      if (input.categoryId) {
        catSource = "manual";
      } else if (input.categoryId === undefined) {
        let payeeName: string | null = input.payeeName ?? null;
        if (payeeId) {
          const [p] = await tx
            .select({ name: payee.name })
            .from(payee)
            .where(and(eq(payee.id, payeeId), eq(payee.householdId, ctx.householdId)));
          payeeName = p?.name ?? payeeName;
        }
        const tagNameRows = tagIds.length
          ? await tx.select({ name: tag.name }).from(tag).where(and(eq(tag.householdId, ctx.householdId), inArray(tag.id, tagIds)))
          : [];
        const res = await categorize(tx, ctx, {
          payee: payeeName,
          rawPayee: input.rawPayee ?? null,
          amount: input.amount,
          accountId: acct.id,
          currency: acct.currency,
          date: input.date,
          tags: tagNameRows.map((r) => r.name),
          payeeId: payeeId ?? null,
        });
        if (res.categoryId) {
          splits[0].categoryId = res.categoryId;
          catSource = res.source === "none" ? null : res.source;
          catConfidence = res.confidence;
        }
      }
    }
    const fx = await computeFx(tx, { householdId: ctx.householdId, currency: acct.currency, base, date: input.date, manualRate: input.fxRate });
    const id = await insertTransaction(tx, ctx, helpers, {
      account: acct,
      date: input.date,
      amount: input.amount,
      type: input.type ?? (input.amount < 0n ? "expense" : "income"),
      status: input.status,
      payeeId: payeeId ?? null,
      rawPayee: input.rawPayee ?? null,
      notes: input.notes ?? null,
      projectId: input.projectId ?? null,
      reimbursable: input.reimbursable,
      customFields: input.customFields,
      fx,
      base,
      splits,
      tagIds,
      categorizationSource: catSource,
      categorizationConfidence: catConfidence,
    });
    await checkDuplicates(tx, ctx, id);
    return loadFull(tx, ctx, id);
  },
});

export const getTransaction = defineService({
  name: "transaction.get",
  action: "transaction.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    return loadFull(tx, ctx, input.id);
  },
});

export const updateTransaction = defineService({
  name: "transaction.update",
  action: "transaction.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    accountId: z.uuid().optional(),
    date: dateStr.optional(),
    amount: minorIn.optional(),
    type: z.enum(["expense", "income"]).optional(),
    status: statusEnum.optional(),
    categoryId: z.uuid().nullable().optional(),
    splits: z.array(splitInput).min(1).max(100).optional(),
    /** string = manual override; null = go back to automatic lookup; omitted = keep. */
    fxRate: rateStr.nullable().optional(),
    ...txFields,
  }),
  async handler(ctx, input, tx, helpers) {
    const beforeFull = await loadFull(tx, ctx, input.id);
    const { splits: oldSplits, tags: _t, linked: _l, payeeName: _p, ...cur } = beforeFull;
    void _t;
    void _l;
    void _p;

    if (input.splits && input.categoryId !== undefined) {
      throw new ValidationError("Pass either categoryId or splits, not both");
    }
    if (cur.type === "transfer") {
      const forbidden =
        input.accountId !== undefined ||
        input.amount !== undefined ||
        input.date !== undefined ||
        input.type !== undefined ||
        input.splits !== undefined ||
        input.categoryId !== undefined ||
        input.fxRate !== undefined;
      if (forbidden) throw new ValidationError("Transfer legs only allow notes, payee, status, project and tag edits");
    }

    const base = await baseCurrencyOf(tx, ctx);
    const acct = input.accountId && input.accountId !== cur.accountId ? await loadAccount(tx, ctx, input.accountId) : null;
    const currencyNow = acct ? acct.currency : cur.currency;
    const date = input.date ?? cur.date;
    const amount = input.amount ?? cur.amount;

    // FX: manual survives updates unless explicitly cleared or the currency changes.
    let fx: Fx;
    if (typeof input.fxRate === "string") {
      fx = await computeFx(tx, { householdId: ctx.householdId, currency: currencyNow, base, date, manualRate: input.fxRate });
    } else if (input.fxRate === null || cur.fxRateSource !== "manual" || currencyNow !== cur.currency) {
      fx = await computeFx(tx, { householdId: ctx.householdId, currency: currencyNow, base, date });
    } else {
      fx = { rate: cur.fxRate, date: cur.fxRateDate, source: "manual" };
    }

    // Splits
    let splits: SplitIn[];
    if (input.splits) {
      splits = input.splits.map((s) => ({
        categoryId: s.categoryId ?? null,
        amount: s.amount,
        note: s.note ?? null,
        projectId: s.projectId ?? (input.projectId === undefined ? cur.projectId : input.projectId),
        excludeFromBudget: s.excludeFromBudget ?? false,
      }));
    } else {
      splits = oldSplits.map((s) => ({
        categoryId: s.categoryId,
        amount: s.amount,
        note: s.note,
        projectId: s.projectId,
        excludeFromBudget: s.excludeFromBudget,
      }));
      if (input.amount !== undefined || input.categoryId !== undefined) {
        if (splits.length !== 1) {
          throw new ValidationError("Transaction has multiple splits; pass splits to change amount or category");
        }
        if (input.amount !== undefined) splits[0].amount = amount;
        if (input.categoryId !== undefined) splits[0].categoryId = input.categoryId;
      }
      if (input.projectId !== undefined) for (const s of splits) s.projectId = input.projectId;
    }
    checkSplitSum(splits, amount);
    await assertOwned(tx, ctx, category, splits.map((s) => s.categoryId), "Category");
    await assertOwned(tx, ctx, project, [input.projectId, ...splits.map((s) => s.projectId)], "Project");
    await applyProjectExclusion(tx, ctx, splits);
    const newCategory = input.splits ? (input.splits.length === 1 ? (input.splits[0].categoryId ?? null) : null) : input.categoryId;
    const categoryChanged = typeof newCategory === "string" && oldSplits.length === 1 && newCategory !== oldSplits[0].categoryId;

    const payeeId = await resolvePayee(tx, ctx, helpers, input);
    const amountBase = await toBase(amount, currencyNow, base, fx.rate, tx);

    const type = cur.type === "transfer" ? "transfer" : (input.type ?? (input.amount !== undefined ? (amount < 0n ? "expense" : "income") : cur.type));
    const set: Partial<typeof transaction.$inferInsert> = {
      date,
      amount,
      currency: currencyNow,
      amountBase,
      fxRate: fx.rate,
      fxRateDate: fx.date,
      fxRateSource: fx.source,
      type,
      updatedAt: new Date(),
    };
    if (acct) set.accountId = acct.id;
    if (input.status !== undefined) set.status = input.status;
    if (payeeId !== undefined) set.payeeId = payeeId;
    if (input.rawPayee !== undefined) set.rawPayee = input.rawPayee;
    if (input.notes !== undefined) set.notes = input.notes;
    if (input.projectId !== undefined) set.projectId = input.projectId;
    if (input.reimbursable !== undefined) {
      set.reimbursable = input.reimbursable;
      set.reimbursementStatus = input.reimbursable ? (cur.reimbursementStatus === "none" ? "expected" : cur.reimbursementStatus) : "none";
    }
    if (input.customFields !== undefined) set.customFields = input.customFields;
    if (categoryChanged) {
      set.categorizationSource = "manual";
      set.categorizationConfidence = null;
    }

    await tx
      .update(transaction)
      .set(set)
      .where(and(eq(transaction.id, input.id), eq(transaction.householdId, ctx.householdId)));
    await tx
      .delete(transactionSplit)
      .where(and(eq(transactionSplit.transactionId, input.id), eq(transactionSplit.householdId, ctx.householdId)));
    await insertSplits(tx, ctx, input.id, splits, amount, currencyNow, base, fx.rate);
    if (input.tagIds) await setTags(tx, ctx, input.id, input.tagIds, true);

    const after = await loadFull(tx, ctx, input.id);
    await helpers.record("transaction", input.id, "update", beforeFull, after);
    await invalidateFrom(tx, ctx, [{ date: cur.date }, { date }]);
    let suggestRule = false;
    if (categoryChanged && typeof newCategory === "string") {
      const c = await recordCorrectionTx(tx, ctx, helpers.record, { transactionId: input.id, categoryId: newCategory });
      suggestRule = c.suggestRule;
    }
    return { ...after, suggestRule };
  },
});

export const deleteTransaction = defineService({
  name: "transaction.delete",
  action: "transaction.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const full = await loadFull(tx, ctx, input.id);
    const row = (await tx.select().from(transaction).where(eq(transaction.id, full.id)))[0];
    const group = await collectGroup(tx, ctx, row, false);
    await softDeleteRows(tx, ctx, helpers, group);
    return { deleted: group.map((r) => r.id) };
  },
});

export const restoreTransaction = defineService({
  name: "transaction.restore",
  action: "transaction.restore",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const [row] = await tx
      .select()
      .from(transaction)
      .where(
        and(
          eq(transaction.id, input.id),
          eq(transaction.householdId, ctx.householdId),
          isNotNull(transaction.deletedAt),
          agentTxFilter(ctx),
        ),
      );
    if (!row) throw new NotFoundError("Transaction not found");
    const group = await collectGroup(tx, ctx, row, true);
    for (const before of group) {
      const [after] = await tx
        .update(transaction)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(and(eq(transaction.id, before.id), eq(transaction.householdId, ctx.householdId)))
        .returning();
      await helpers.record("transaction", before.id, "restore", before, after);
    }
    await invalidateFrom(tx, ctx, group);
    return { restored: group.map((r) => r.id) };
  },
});

/* ------------------------------------------------------------------ */
/* list / trash                                                        */
/* ------------------------------------------------------------------ */

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function filterConditions(ctx: Context, f: TransactionFilter): (SQL | undefined)[] {
  const conds: (SQL | undefined)[] = [];
  if (f.dateFrom) conds.push(sql`${transaction.date} >= ${f.dateFrom}`);
  if (f.dateTo) conds.push(sql`${transaction.date} <= ${f.dateTo}`);
  if (f.accountIds?.length) conds.push(inArray(transaction.accountId, f.accountIds));
  if (f.payeeIds?.length) conds.push(inArray(transaction.payeeId, f.payeeIds));
  if (f.categoryIds?.length) {
    conds.push(
      sql`exists (select 1 from ${transactionSplit} where ${transactionSplit.transactionId} = ${transaction.id} and ${inArray(transactionSplit.categoryId, f.categoryIds)})`,
    );
  }
  if (f.tagIds?.length) {
    conds.push(
      sql`exists (select 1 from ${transactionTag} where ${transactionTag.transactionId} = ${transaction.id} and ${inArray(transactionTag.tagId, f.tagIds)})`,
    );
  }
  if (f.projectId) {
    conds.push(
      or(
        eq(transaction.projectId, f.projectId),
        sql`exists (select 1 from ${transactionSplit} where ${transactionSplit.transactionId} = ${transaction.id} and ${transactionSplit.projectId} = ${f.projectId})`,
      ),
    );
  }
  if (f.amountMin !== undefined) conds.push(sql`abs(${transaction.amountBase}) >= ${f.amountMin}::bigint`);
  if (f.amountMax !== undefined) conds.push(sql`abs(${transaction.amountBase}) <= ${f.amountMax}::bigint`);
  if (f.status?.length) conds.push(inArray(transaction.status, f.status));
  else if (!f.includeDrafts) conds.push(ne(transaction.status, "draft"));
  if (f.text) {
    const p = likePattern(f.text);
    conds.push(or(ilike(transaction.notes, p), ilike(transaction.rawPayee, p), ilike(payee.name, p)));
  }
  conds.push(agentTxFilter(ctx));
  return conds;
}

async function hydrate(tx: Tx, ctx: Context, rows: { t: Row; payeeName: string | null; accountName: string }[]) {
  const ids = rows.map((r) => r.t.id);
  if (ids.length === 0) return [];
  const splits = await tx
    .select()
    .from(transactionSplit)
    .where(and(eq(transactionSplit.householdId, ctx.householdId), inArray(transactionSplit.transactionId, ids)))
    .orderBy(asc(transactionSplit.id));
  const tags = await tx
    .select({ transactionId: transactionTag.transactionId, tagId: transactionTag.tagId })
    .from(transactionTag)
    .where(and(eq(transactionTag.householdId, ctx.householdId), inArray(transactionTag.transactionId, ids)));
  const splitsBy = new Map<string, SplitRow[]>();
  for (const s of splits) splitsBy.set(s.transactionId, [...(splitsBy.get(s.transactionId) ?? []), s]);
  const tagsBy = new Map<string, string[]>();
  for (const t of tags) tagsBy.set(t.transactionId, [...(tagsBy.get(t.transactionId) ?? []), t.tagId]);
  return rows.map((r) => ({
    ...r.t,
    payeeName: r.payeeName,
    accountName: r.accountName,
    splits: splitsBy.get(r.t.id) ?? [],
    tagIds: tagsBy.get(r.t.id) ?? [],
  }));
}

const SORTS = { date: transaction.date, amount: transaction.amountBase } as const;

function encodeCursor(v: string, id: string) {
  return Buffer.from(JSON.stringify({ v, id })).toString("base64url");
}
function decodeCursor(c: string): { v: string; id: string } {
  try {
    const o = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { v?: unknown; id?: unknown };
    if (typeof o.v === "string" && typeof o.id === "string" && z.uuid().safeParse(o.id).success) return { v: o.v, id: o.id };
  } catch {
    /* fallthrough */
  }
  throw new ValidationError("Invalid cursor");
}

export const listTransactions = defineService({
  name: "transaction.list",
  action: "transaction.read",
  write: false,
  input: transactionFilterSchema.extend({
    sortBy: z.enum(["date", "amount"]).default("date"),
    sortDir: z.enum(["asc", "desc"]).default("desc"),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
    cursor: z.string().max(500).optional(),
  }),
  async handler(ctx, input, tx) {
    const baseWhere = [
      eq(transaction.householdId, ctx.householdId),
      isNull(transaction.deletedAt),
      ...filterConditions(ctx, input),
    ];
    const [{ total }] = await tx
      .select({ total: count() })
      .from(transaction)
      .leftJoin(payee, eq(payee.id, transaction.payeeId))
      .where(and(...baseWhere));

    const col = SORTS[input.sortBy];
    const desc_ = input.sortDir === "desc";
    const where = [...baseWhere];
    if (input.cursor) {
      const c = decodeCursor(input.cursor);
      const cast = input.sortBy === "date" ? sql`${c.v}::date` : sql`${c.v}::bigint`;
      where.push(
        desc_
          ? sql`(${col}, ${transaction.id}) < (${cast}, ${c.id}::uuid)`
          : sql`(${col}, ${transaction.id}) > (${cast}, ${c.id}::uuid)`,
      );
    }
    const rows = await tx
      .select({ t: transaction, payeeName: payee.name, accountName: account.name })
      .from(transaction)
      .leftJoin(payee, eq(payee.id, transaction.payeeId))
      .innerJoin(account, eq(account.id, transaction.accountId))
      .where(and(...where))
      .orderBy(desc_ ? desc(col) : asc(col), desc_ ? desc(transaction.id) : asc(transaction.id))
      .limit(input.limit + 1)
      .offset(input.cursor ? 0 : input.offset);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor(input.sortBy === "date" ? last.t.date : last.t.amountBase.toString(), last.t.id)
        : null;
    return {
      items: await hydrate(tx, ctx, page.map((r) => ({ ...r, payeeName: r.payeeName ?? null }))),
      total: Number(total),
      limit: input.limit,
      offset: input.cursor ? 0 : input.offset,
      nextCursor,
    };
  },
});

export const listTrash = defineService({
  name: "transaction.listTrash",
  action: "transaction.read",
  write: false,
  input: z.object({
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async handler(ctx, input, tx) {
    const where = and(
      eq(transaction.householdId, ctx.householdId),
      isNotNull(transaction.deletedAt),
      agentTxFilter(ctx),
    );
    const [{ total }] = await tx.select({ total: count() }).from(transaction).where(where);
    const rows = await tx
      .select({ t: transaction, payeeName: payee.name, accountName: account.name })
      .from(transaction)
      .leftJoin(payee, eq(payee.id, transaction.payeeId))
      .innerJoin(account, eq(account.id, transaction.accountId))
      .where(where)
      .orderBy(desc(transaction.deletedAt), desc(transaction.id))
      .limit(input.limit)
      .offset(input.offset);
    return {
      items: await hydrate(tx, ctx, rows.map((r) => ({ ...r, payeeName: r.payeeName ?? null }))),
      total: Number(total),
    };
  },
});

/* ------------------------------------------------------------------ */
/* transfers                                                           */
/* ------------------------------------------------------------------ */

export const createTransfer = defineService({
  name: "transaction.createTransfer",
  action: "transaction.create",
  write: true,
  input: z.object({
    fromAccountId: z.uuid(),
    toAccountId: z.uuid(),
    date: dateStr,
    /** Positive magnitude in the source account currency. */
    amountFrom: positiveMinor,
    /** Positive magnitude in the destination currency. Required when currencies differ. */
    amountTo: positiveMinor.optional(),
    status: statusEnum.default("cleared"),
    notes: z.string().trim().max(5000).nullable().optional(),
    fee: z.object({ amount: positiveMinor, categoryId: z.uuid().nullable().optional() }).optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    if (input.fromAccountId === input.toAccountId) throw new ValidationError("Transfer needs two different accounts");
    const from = await loadAccount(tx, ctx, input.fromAccountId);
    const to = await loadAccount(tx, ctx, input.toAccountId);
    const base = await baseCurrencyOf(tx, ctx);

    let amountTo = input.amountTo;
    if (from.currency === to.currency) {
      if (amountTo !== undefined && amountTo !== input.amountFrom) {
        throw new ValidationError("Same-currency transfer legs must have equal amounts");
      }
      amountTo = input.amountFrom;
    } else if (amountTo === undefined) {
      throw new ValidationError("amountTo is required for a cross-currency transfer");
    }

    let feeCategory: string | null = null;
    if (input.fee) {
      if (input.fee.categoryId) {
        await assertOwned(tx, ctx, category, [input.fee.categoryId], "Category");
        feeCategory = input.fee.categoryId;
      } else {
        const [fees] = await tx
          .select({ id: category.id })
          .from(category)
          .where(
            and(
              eq(category.householdId, ctx.householdId),
              isNull(category.deletedAt),
              eq(category.isSystem, true),
              eq(category.name, "Fees"),
            ),
          )
          .limit(1);
        feeCategory = fees?.id ?? null;
      }
    }

    const transferId = crypto.randomUUID();
    const fxFrom = await computeFx(tx, { householdId: ctx.householdId, currency: from.currency, base, date: input.date });
    const fxTo = await computeFx(tx, { householdId: ctx.householdId, currency: to.currency, base, date: input.date });
    const common = {
      date: input.date,
      type: "transfer" as const,
      status: input.status,
      payeeId: null,
      rawPayee: null,
      notes: input.notes ?? null,
      projectId: null,
      transferId,
      base,
      tagIds: [],
    };
    const fromId = await insertTransaction(tx, ctx, helpers, {
      ...common,
      account: from,
      amount: -input.amountFrom,
      fx: fxFrom,
      splits: [{ categoryId: null, amount: -input.amountFrom, note: null, projectId: null, excludeFromBudget: false }],
    });
    const toId = await insertTransaction(tx, ctx, helpers, {
      ...common,
      account: to,
      amount: amountTo,
      fx: fxTo,
      splits: [{ categoryId: null, amount: amountTo, note: null, projectId: null, excludeFromBudget: false }],
    });
    let feeId: string | null = null;
    if (input.fee) {
      feeId = await insertTransaction(tx, ctx, helpers, {
        account: from,
        date: input.date,
        amount: -input.fee.amount,
        type: "expense",
        status: input.status,
        payeeId: null,
        rawPayee: null,
        notes: "Transfer fee",
        projectId: null,
        linkedToTransactionId: fromId,
        fx: fxFrom,
        base,
        splits: [{ categoryId: feeCategory, amount: -input.fee.amount, note: null, projectId: null, excludeFromBudget: false }],
        tagIds: [],
      });
    }
    return {
      transferId,
      from: await loadFull(tx, ctx, fromId),
      to: await loadFull(tx, ctx, toId),
      fee: feeId ? await loadFull(tx, ctx, feeId) : null,
    };
  },
});

/* ------------------------------------------------------------------ */
/* bulk                                                                */
/* ------------------------------------------------------------------ */

export const bulkUpdate = defineService({
  name: "transaction.bulkUpdate",
  action: "transaction.bulk",
  write: true,
  input: z
    .object({
      ids: z.array(z.uuid()).min(1).max(500),
      set: z
        .object({
          categoryId: z.uuid().nullable().optional(),
          addTagIds: z.array(z.uuid()).max(50).optional(),
          status: z.enum(["pending", "cleared"]).optional(),
          projectId: z.uuid().nullable().optional(),
        })
        .optional(),
      delete: z.boolean().optional(),
    })
    .refine((v) => (v.set !== undefined) !== (v.delete === true), "Pass exactly one of set or delete"),
  async handler(ctx, input, tx, helpers) {
    const ids = [...new Set(input.ids)];
    const rows = await tx
      .select()
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          inArray(transaction.id, ids),
          agentTxFilter(ctx),
        ),
      );
    if (rows.length !== ids.length) throw new NotFoundError("Transaction not found");

    if (input.delete) {
      const all = new Map<string, Row>();
      for (const r of rows) {
        if (all.has(r.id)) continue;
        for (const g of await collectGroup(tx, ctx, r, false)) all.set(g.id, g);
      }
      await softDeleteRows(tx, ctx, helpers, [...all.values()]);
      return { updated: all.size, skipped: [] as string[] };
    }

    const set = input.set!;
    await assertOwned(tx, ctx, category, [set.categoryId], "Category");
    await assertOwned(tx, ctx, project, [set.projectId], "Project");
    await assertOwned(tx, ctx, tag, set.addTagIds ?? [], "Tag");

    const skipped: string[] = [];
    let categoryTargets = new Set<string>();
    if (set.categoryId !== undefined) {
      const counts = await tx
        .select({ id: transactionSplit.transactionId, n: count() })
        .from(transactionSplit)
        .where(and(eq(transactionSplit.householdId, ctx.householdId), inArray(transactionSplit.transactionId, ids)))
        .groupBy(transactionSplit.transactionId);
      const single = new Set(counts.filter((c) => Number(c.n) === 1).map((c) => c.id));
      categoryTargets = new Set(rows.filter((r) => r.type !== "transfer" && single.has(r.id)).map((r) => r.id));
      for (const r of rows) if (!categoryTargets.has(r.id)) skipped.push(r.id);
    }

    const now = new Date();
    let updated = 0;
    for (const before of rows) {
      const patch: Partial<typeof transaction.$inferInsert> = {};
      if (set.status !== undefined) patch.status = set.status;
      if (set.projectId !== undefined) patch.projectId = set.projectId;
      const touchesRow = Object.keys(patch).length > 0 || set.categoryId !== undefined || !!set.addTagIds?.length;
      const catApplies = set.categoryId !== undefined && categoryTargets.has(before.id);
      const otherChange = Object.keys(patch).length > 0 || !!set.addTagIds?.length;
      if (!touchesRow || (!otherChange && !catApplies)) continue;
      updated += 1;
      const [after] = await tx
        .update(transaction)
        .set({ ...patch, updatedAt: now })
        .where(and(eq(transaction.id, before.id), eq(transaction.householdId, ctx.householdId)))
        .returning();
      if (set.projectId !== undefined) {
        await tx
          .update(transactionSplit)
          .set({ projectId: set.projectId, updatedAt: now })
          .where(and(eq(transactionSplit.transactionId, before.id), eq(transactionSplit.householdId, ctx.householdId)));
      }
      if (set.categoryId !== undefined && categoryTargets.has(before.id)) {
        await tx
          .update(transactionSplit)
          .set({ categoryId: set.categoryId, updatedAt: now })
          .where(and(eq(transactionSplit.transactionId, before.id), eq(transactionSplit.householdId, ctx.householdId)));
      }
      if (set.addTagIds?.length) await setTags(tx, ctx, before.id, set.addTagIds, false);
      await helpers.record("transaction", before.id, "update", before, { ...after, bulkSet: set });
    }
    await invalidateFrom(tx, ctx, rows);
    return { updated, skipped };
  },
});

/* ------------------------------------------------------------------ */
/* refunds                                                             */
/* ------------------------------------------------------------------ */

export const createRefund = defineService({
  name: "transaction.createRefund",
  action: "transaction.create",
  write: true,
  input: z.object({
    originalId: z.uuid(),
    /** Positive magnitude in the original account currency. */
    amount: positiveMinor,
    date: dateStr.optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    status: statusEnum.default("cleared"),
  }),
  async handler(ctx, input, tx, helpers) {
    const orig = await loadFull(tx, ctx, input.originalId);
    if (orig.type !== "expense" || orig.amount >= 0n) throw new ValidationError("Only expenses can be refunded");
    if (orig.refundOfTransactionId) throw new ValidationError("A refund cannot itself be refunded");
    const already = orig.linked.refunds.reduce((a, r) => a + r.amount, 0n);
    if (already + input.amount > -orig.amount) throw new ValidationError("Refund exceeds the original amount");

    const acct = await loadAccount(tx, ctx, orig.accountId);
    const base = await baseCurrencyOf(tx, ctx);
    const date = input.date ?? orig.date;
    const fx = await computeFx(tx, { householdId: ctx.householdId, currency: acct.currency, base, date });
    // Same category as the original's largest split.
    const main = [...orig.splits].sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0))[0];
    const id = await insertTransaction(tx, ctx, helpers, {
      account: acct,
      date,
      amount: input.amount,
      type: "expense",
      status: input.status,
      payeeId: orig.payeeId,
      rawPayee: orig.rawPayee,
      notes: input.notes ?? null,
      projectId: orig.projectId,
      refundOfTransactionId: orig.id,
      fx,
      base,
      splits: [
        {
          categoryId: main?.categoryId ?? null,
          amount: input.amount,
          note: null,
          projectId: main?.projectId ?? null,
          excludeFromBudget: main?.excludeFromBudget ?? false,
        },
      ],
      tagIds: orig.tags.map((t) => t.id),
    });
    return loadFull(tx, ctx, id);
  },
});

/* ------------------------------------------------------------------ */
/* drafts                                                              */
/* ------------------------------------------------------------------ */

export const confirmDraft = defineService({
  name: "transaction.confirmDraft",
  action: "transaction.update",
  write: true,
  input: z.object({ id: z.uuid(), status: z.enum(["pending", "cleared"]).default("cleared") }),
  async handler(ctx, input, tx, helpers) {
    const before = await loadFull(tx, ctx, input.id);
    if (before.status !== "draft") throw new ConflictError("Transaction is not a draft");
    await tx
      .update(transaction)
      .set({ status: input.status, updatedAt: new Date() })
      .where(and(eq(transaction.id, input.id), eq(transaction.householdId, ctx.householdId)));
    const after = await loadFull(tx, ctx, input.id);
    await helpers.record("transaction", input.id, "update", before, after);
    await invalidateFrom(tx, ctx, [{ date: before.date }]);
    await checkDuplicates(tx, ctx, input.id);
    return after;
  },
});

export const discardDraft = defineService({
  name: "transaction.discardDraft",
  action: "transaction.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const full = await loadFull(tx, ctx, input.id);
    if (full.status !== "draft") throw new ConflictError("Transaction is not a draft");
    const row = (await tx.select().from(transaction).where(eq(transaction.id, full.id)))[0];
    await softDeleteRows(tx, ctx, helpers, [row]);
    return { deleted: [row.id] };
  },
});
