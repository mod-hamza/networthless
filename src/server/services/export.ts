import { and, asc, eq, gte, inArray, isNull, lte, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { type Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { budget, budgetAllocation, budgetCategory, budgetMove } from "@/db/schema/budgets";
import { category, payee, rule, tag } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { goal, goalContribution } from "@/db/schema/planning";
import { recurringOccurrence, recurringTemplate } from "@/db/schema/recurring";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import { fromMinor } from "@/lib/money";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

/** Bump only on a breaking change to the full JSON shape. Documented in docs/EXPORT_SCHEMA.md. */
export const EXPORT_SCHEMA_VERSION = 1;

/** Columns dropped from every exported row. None of them is a secret; they are dropped because they are tenant or demo plumbing. */
const DROPPED_COLUMNS = new Set(["householdId", "isDemo", "deletedAt"]);

const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Dates must be YYYY-MM-DD")
  .refine(isRealDate, "Invalid date");

/** Only dateFrom, dateTo and accountIds are read. Other keys are accepted and ignored. */
const transactionFilter = z
  .object({
    dateFrom: isoDate.optional(),
    dateTo: isoDate.optional(),
    accountIds: z.array(z.uuid()).max(500).optional(),
  })
  .loose();

type TxFilter = z.output<typeof transactionFilter>;

const CSV_HEADER = [
  "date",
  "account",
  "payee",
  "category",
  "amount",
  "currency",
  "amount_base",
  "status",
  "tags",
  "notes",
];

/** RFC 4180: quote when the field holds a comma, double quote, CR or LF; double any inner quote. */
export function csvField(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function liveTransactions(householdId: string, f: TxFilter): SQL | undefined {
  return and(
    eq(transaction.householdId, householdId),
    isNull(transaction.deletedAt),
    eq(transaction.isDemo, false),
    f.dateFrom ? gte(transaction.date, f.dateFrom) : undefined,
    f.dateTo ? lte(transaction.date, f.dateTo) : undefined,
    f.accountIds && f.accountIds.length > 0 ? inArray(transaction.accountId, f.accountIds) : undefined,
  );
}

async function currencyDecimals(tx: Tx): Promise<Map<string, number>> {
  const rows = await tx.select({ code: currency.code, decimals: currency.decimals }).from(currency);
  return new Map(rows.map((r) => [r.code, r.decimals]));
}

/** Amounts go out as exact decimal strings. Unknown currency falls back to 2 decimals. */
const dec = (m: Map<string, number>, code: string) => m.get(code) ?? 2;

/**
 * Transactions as CSV, one line per split (or one line for an unsplit transaction).
 * Amounts are decimal strings in the transaction currency; amount_base is in the household base currency.
 * Demo rows and soft-deleted rows are never exported.
 */
export const exportTransactionsCsv = defineService({
  name: "export.transactionsCsv",
  action: "export.transactions",
  input: transactionFilter,
  write: false,
  async handler(ctx, input, tx) {
    if (input.dateFrom && input.dateTo && input.dateFrom > input.dateTo) {
      throw new ValidationError("dateFrom is after dateTo");
    }
    const [h] = await tx
      .select({ baseCurrency: household.baseCurrency })
      .from(household)
      .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
    if (!h) throw new NotFoundError("Household not found");

    const where = liveTransactions(ctx.householdId, input);
    const decimals = await currencyDecimals(tx);
    const baseDecimals = dec(decimals, h.baseCurrency);

    const rows = await tx
      .select({
        id: transaction.id,
        date: transaction.date,
        accountName: account.name,
        payeeName: payee.name,
        amount: transaction.amount,
        currency: transaction.currency,
        amountBase: transaction.amountBase,
        status: transaction.status,
        notes: transaction.notes,
      })
      .from(transaction)
      .innerJoin(account, and(eq(account.id, transaction.accountId), eq(account.householdId, ctx.householdId)))
      .leftJoin(payee, and(eq(payee.id, transaction.payeeId), eq(payee.householdId, ctx.householdId)))
      .where(where)
      .orderBy(asc(transaction.date), asc(transaction.id));

    const splits = await tx
      .select({
        transactionId: transactionSplit.transactionId,
        splitId: transactionSplit.id,
        amount: transactionSplit.amount,
        amountBase: transactionSplit.amountBase,
        categoryName: category.name,
      })
      .from(transactionSplit)
      .innerJoin(transaction, eq(transaction.id, transactionSplit.transactionId))
      .leftJoin(category, and(eq(category.id, transactionSplit.categoryId), eq(category.householdId, ctx.householdId)))
      .where(and(eq(transactionSplit.householdId, ctx.householdId), where))
      .orderBy(asc(transactionSplit.id));

    const tagRows = await tx
      .select({ transactionId: transactionTag.transactionId, name: tag.name })
      .from(transactionTag)
      .innerJoin(transaction, eq(transaction.id, transactionTag.transactionId))
      .innerJoin(tag, and(eq(tag.id, transactionTag.tagId), eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt)))
      .where(and(eq(transactionTag.householdId, ctx.householdId), where));

    const splitsBy = new Map<string, typeof splits>();
    for (const s of splits) {
      const list = splitsBy.get(s.transactionId) ?? [];
      list.push(s);
      splitsBy.set(s.transactionId, list);
    }
    const tagsBy = new Map<string, string[]>();
    for (const t of tagRows) {
      const list = tagsBy.get(t.transactionId) ?? [];
      list.push(t.name);
      tagsBy.set(t.transactionId, list);
    }

    const lines: string[] = [CSV_HEADER.map(csvField).join(",")];
    for (const r of rows) {
      const txDecimals = dec(decimals, r.currency);
      const tags = (tagsBy.get(r.id) ?? []).sort().join(";");
      const lineFor = (categoryName: string | null, amount: bigint, amountBase: bigint | null) =>
        [
          r.date,
          r.accountName,
          r.payeeName ?? "",
          categoryName ?? "",
          fromMinor(amount, txDecimals),
          r.currency,
          amountBase === null ? "" : fromMinor(amountBase, baseDecimals),
          r.status,
          tags,
          r.notes ?? "",
        ]
          .map(csvField)
          .join(",");

      const own = splitsBy.get(r.id) ?? [];
      if (own.length === 0) {
        lines.push(lineFor(null, r.amount, r.amountBase));
      } else {
        for (const s of own) lines.push(lineFor(s.categoryName, s.amount, s.amountBase));
      }
    }
    return lines.join("\r\n") + "\r\n";
  },
});

/** Money and timestamps to JSON-safe values: bigint becomes a decimal string, Date becomes ISO 8601. */
function jsonSafe(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  }
  return v;
}

function plain<T extends object>(row: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !DROPPED_COLUMNS.has(k)));
}

function groupBy<T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k) ?? [];
    list.push(r);
    m.set(k, list);
  }
  return m;
}

/**
 * Full household export, schema version 1 (docs/EXPORT_SCHEMA.md).
 * Whitelist by table: only the tables listed below are read. Auth, sessions, API tokens,
 * TOTP, agent and provider keys, notification channels, attachments and job logs are never read.
 * Soft-deleted rows and is_demo rows are skipped. Children (splits, allocations, ...) are kept only when their parent is exported.
 */
export const exportFullJson = defineService({
  name: "export.fullJson",
  action: "export.full",
  input: z.object({}).loose(),
  write: false,
  async handler(ctx: Context, _input, tx) {
    const hid = ctx.householdId;
    const live = (t: { householdId: AnyPgColumn; deletedAt: AnyPgColumn }) =>
      and(eq(t.householdId, hid), isNull(t.deletedAt));

    const [h] = await tx
      .select()
      .from(household)
      .where(and(eq(household.id, hid), isNull(household.deletedAt)));
    if (!h) throw new NotFoundError("Household not found");

    const accountRows = await tx
      .select()
      .from(account)
      .where(and(live(account), eq(account.isDemo, false)))
      .orderBy(asc(account.sortOrder), asc(account.id));
    const categoryRows = await tx.select().from(category).where(live(category));
    const tagRows = await tx.select().from(tag).where(live(tag));
    const payeeRows = await tx.select().from(payee).where(live(payee));
    const txRows = await tx
      .select()
      .from(transaction)
      .where(and(live(transaction), eq(transaction.isDemo, false)))
      .orderBy(asc(transaction.date), asc(transaction.id));
    const splitRows = await tx.select().from(transactionSplit).where(eq(transactionSplit.householdId, hid));
    const txTagRows = await tx.select().from(transactionTag).where(eq(transactionTag.householdId, hid));
    const budgetRows = await tx.select().from(budget).where(live(budget));
    const budgetCatRows = await tx.select().from(budgetCategory).where(live(budgetCategory));
    const allocRows = await tx.select().from(budgetAllocation).where(eq(budgetAllocation.householdId, hid));
    const moveRows = await tx.select().from(budgetMove).where(eq(budgetMove.householdId, hid));
    const ruleRows = await tx.select().from(rule).where(live(rule)).orderBy(asc(rule.position), asc(rule.id));
    const goalRows = await tx.select().from(goal).where(live(goal));
    const contribRows = await tx.select().from(goalContribution).where(live(goalContribution));
    const templateRows = await tx.select().from(recurringTemplate).where(live(recurringTemplate));
    const occurrenceRows = await tx.select().from(recurringOccurrence).where(eq(recurringOccurrence.householdId, hid));

    // Child filters: keep a child only when its parent is in the export.
    const txIds = new Set(txRows.map((r) => r.id));
    const tagIds = new Set(tagRows.map((r) => r.id));
    const budgetIds = new Set(budgetRows.map((r) => r.id));
    const budgetCatIds = new Set(budgetCatRows.map((r) => r.id));
    const goalIds = new Set(goalRows.map((r) => r.id));
    const templateIds = new Set(templateRows.map((r) => r.id));

    const splitsBy = groupBy(
      splitRows.filter((s) => txIds.has(s.transactionId)),
      (s) => s.transactionId,
    );
    const tagIdsBy = groupBy(
      txTagRows.filter((t) => txIds.has(t.transactionId) && tagIds.has(t.tagId)),
      (t) => t.transactionId,
    );
    const catsBy = groupBy(
      budgetCatRows.filter((c) => budgetIds.has(c.budgetId)),
      (c) => c.budgetId,
    );
    const allocsBy = groupBy(
      allocRows.filter((a) => budgetCatIds.has(a.budgetCategoryId)),
      (a) => a.budgetCategoryId,
    );
    const movesBy = groupBy(
      moveRows.filter((m) => budgetIds.has(m.budgetId)),
      (m) => m.budgetId,
    );
    const contribsBy = groupBy(
      contribRows.filter((c) => goalIds.has(c.goalId)),
      (c) => c.goalId,
    );
    const occurrencesBy = groupBy(
      occurrenceRows.filter((o) => templateIds.has(o.templateId)),
      (o) => o.templateId,
    );

    const out = {
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: new Date(),
      household: {
        name: h.name,
        baseCurrency: h.baseCurrency,
        timezone: h.timezone,
        firstDayOfWeek: h.firstDayOfWeek,
        trashRetentionDays: h.trashRetentionDays,
        agentLogRetentionDays: h.agentLogRetentionDays,
      },
      accounts: accountRows.map(plain),
      categories: categoryRows.map(plain),
      tags: tagRows.map(plain),
      payees: payeeRows.map(plain),
      transactions: txRows.map((t) => ({
        ...plain(t),
        splits: (splitsBy.get(t.id) ?? []).map(plain),
        tagIds: (tagIdsBy.get(t.id) ?? []).map((x) => x.tagId),
      })),
      budgets: budgetRows.map((b) => ({
        ...plain(b),
        categories: (catsBy.get(b.id) ?? []).map((c) => ({
          ...plain(c),
          allocations: (allocsBy.get(c.id) ?? []).map(plain),
        })),
        moves: (movesBy.get(b.id) ?? []).map(plain),
      })),
      rules: ruleRows.map(plain),
      goals: goalRows.map((g) => ({
        ...plain(g),
        contributions: (contribsBy.get(g.id) ?? []).map(plain),
      })),
      recurring: {
        templates: templateRows.map((t) => ({
          ...plain(t),
          occurrences: (occurrencesBy.get(t.id) ?? []).map(plain),
        })),
      },
    };
    return jsonSafe(out) as Record<string, unknown>;
  },
});
