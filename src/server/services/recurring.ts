import { and, asc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { category, payee } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import {
  AMOUNT_MODELS,
  RECURRING_TYPES,
  bill,
  recurringOccurrence,
  recurringTemplate,
} from "@/db/schema/recurring";
import { transaction } from "@/db/schema/transactions";
import { addDays } from "@/lib/engine/cal";
import { occurrences, type RecurrenceRule } from "@/lib/engine/recurrence";
import { todayInTz } from "@/lib/dates";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { createTransaction, createTransfer, deleteTransaction } from "./transactions";

/* ------------------------------------------------------------------ */
/* shared bits                                                         */
/* ------------------------------------------------------------------ */

export const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Invalid date");

/** Signed minor-unit amount as bigint. Accepts bigint, integer number, or integer string. */
export const minorIn = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v));

export const ruleInput = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(1000).default(1),
  /** 0=Sun..6=Sat. The template stores a single weekday. */
  byWeekday: z.array(z.number().int().min(0).max(6)).max(1).optional(),
  /** 1..31 or -1 (last day). */
  byMonthDay: z
    .number()
    .int()
    .min(-1)
    .max(31)
    .refine((n) => n !== 0, "Invalid day of month")
    .optional(),
  start: dateStr,
  until: dateStr.optional(),
  count: z.number().int().min(1).max(100000).optional(),
});
export type RuleInput = z.input<typeof ruleInput>;

type TemplateRow = typeof recurringTemplate.$inferSelect;
type OccurrenceRow = typeof recurringOccurrence.$inferSelect;

export function ruleOf(t: TemplateRow): RecurrenceRule {
  return {
    freq: t.frequency,
    interval: t.intervalCount,
    byWeekday: t.weekday != null ? [t.weekday] : undefined,
    byMonthDay: t.dayOfMonth ?? undefined,
    start: t.startDate,
    until: t.endDate ?? undefined,
    count: t.maxCount ?? undefined,
  };
}

function ruleColumns(rule: z.output<typeof ruleInput>) {
  if (rule.until && rule.until < rule.start) throw new ValidationError("End date is before start date");
  const startMonth = Number(rule.start.slice(5, 7));
  return {
    frequency: rule.freq,
    intervalCount: rule.interval,
    weekday: rule.freq === "weekly" ? (rule.byWeekday?.[0] ?? null) : null,
    dayOfMonth: rule.freq === "monthly" || rule.freq === "yearly" ? (rule.byMonthDay ?? null) : null,
    monthOfYear: rule.freq === "yearly" ? startMonth : null,
    startDate: rule.start,
    endDate: rule.until ?? null,
    maxCount: rule.count ?? null,
  };
}

export async function householdTz(tx: Tx, householdId: string): Promise<string> {
  const [hh] = await tx
    .select({ tz: household.timezone })
    .from(household)
    .where(and(eq(household.id, householdId), isNull(household.deletedAt)));
  if (!hh) throw new NotFoundError("Household not found");
  return hh.tz;
}

export async function loadAccount(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(account)
    .where(and(eq(account.id, id), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!row) throw new NotFoundError("Account not found");
  return row;
}

export async function assertCategory(tx: Tx, ctx: Context, id: string | null | undefined) {
  if (!id) return;
  const [row] = await tx
    .select({ id: category.id })
    .from(category)
    .where(and(eq(category.id, id), eq(category.householdId, ctx.householdId), isNull(category.deletedAt)));
  if (!row) throw new NotFoundError("Category not found");
}

export async function assertPayee(tx: Tx, ctx: Context, id: string | null | undefined) {
  if (!id) return;
  const [row] = await tx
    .select({ id: payee.id })
    .from(payee)
    .where(and(eq(payee.id, id), eq(payee.householdId, ctx.householdId), isNull(payee.deletedAt)));
  if (!row) throw new NotFoundError("Payee not found");
}

function signedAmount(type: (typeof RECURRING_TYPES)[number], amount: bigint): bigint {
  const abs = amount < 0n ? -amount : amount;
  if (abs === 0n) throw new ValidationError("Amount must not be zero");
  return type === "expense" ? -abs : abs;
}

/* ------------------------------------------------------------------ */
/* internal tx-level ops (also used by bills)                          */
/* ------------------------------------------------------------------ */

export const templateFields = {
  name: z.string().trim().min(1).max(120),
  type: z.enum(RECURRING_TYPES),
  rule: ruleInput,
  /** "estimate" is an alias of "variable". */
  amountModel: z.enum([...AMOUNT_MODELS, "estimate"]).default("fixed"),
  /** Magnitude or signed; stored signed by type (expense negative). */
  amount: minorIn,
  accountId: z.uuid(),
  toAccountId: z.uuid().nullish(),
  categoryId: z.uuid().nullish(),
  payeeId: z.uuid().nullish(),
  notes: z.string().trim().max(2000).nullish(),
  autoPost: z.boolean().default(false),
};
const templateObj = z.object(templateFields);
export type TemplateInput = z.output<typeof templateObj>;

export async function insertTemplate(tx: Tx, ctx: Context, helpers: Helpers, input: TemplateInput) {
  const acct = await loadAccount(tx, ctx, input.accountId);
  if (input.type === "transfer") {
    if (!input.toAccountId) throw new ValidationError("Transfer needs a destination account");
    if (input.toAccountId === input.accountId) throw new ValidationError("Transfer needs two different accounts");
    const to = await loadAccount(tx, ctx, input.toAccountId);
    if (to.currency !== acct.currency) throw new ValidationError("Recurring transfers must be in a single currency");
  } else if (input.toAccountId) {
    throw new ValidationError("Only transfers have a destination account");
  }
  await assertCategory(tx, ctx, input.categoryId);
  await assertPayee(tx, ctx, input.payeeId);
  const [row] = await tx
    .insert(recurringTemplate)
    .values({
      householdId: ctx.householdId,
      name: input.name,
      type: input.type,
      ...ruleColumns(input.rule),
      amountModel: input.amountModel === "estimate" ? "variable" : input.amountModel,
      amount: signedAmount(input.type, input.amount),
      currency: acct.currency,
      accountId: input.accountId,
      transferToAccountId: input.toAccountId ?? null,
      categoryId: input.categoryId ?? null,
      payeeId: input.payeeId ?? null,
      notes: input.notes ?? null,
      postingMode: input.autoPost ? "auto_post" : "confirm",
    })
    .returning();
  await helpers.record("recurring_template", row.id, "create", null, row);
  return row;
}

/**
 * Insert missing occurrences from (generatedThrough+1 | max(start, today)) through today+horizon.
 * Idempotent via the (template, due date) unique index. Creates bill rows when the template is a bill.
 */
export async function generateForTemplate(
  tx: Tx,
  ctx: Context,
  helpers: Helpers,
  tpl: TemplateRow,
  horizonDays: number,
  today: string,
  newBill?: { name: string; reminderLeadDays: number[] },
): Promise<OccurrenceRow[]> {
  const to = addDays(today, horizonDays);
  const base = tpl.generatedThrough ? addDays(tpl.generatedThrough, 1) : today;
  const from = base > tpl.startDate ? base : tpl.startDate;
  const inserted: OccurrenceRow[] = [];
  if (from <= to && tpl.active) {
    const dates = occurrences(ruleOf(tpl), from, to);
    if (dates.length > 0) {
      const status = tpl.postingMode === "auto_post" ? ("scheduled" as const) : ("pending_confirm" as const);
      const rows = await tx
        .insert(recurringOccurrence)
        .values(dates.map((d) => ({ householdId: ctx.householdId, templateId: tpl.id, dueDate: d, status })))
        .onConflictDoNothing()
        .returning();
      inserted.push(...rows);
      for (const r of rows) await helpers.record("recurring_occurrence", r.id, "create", null, r);

      const [existing] = newBill
        ? []
        : await tx
            .select()
            .from(bill)
            .where(and(eq(bill.householdId, ctx.householdId), eq(bill.templateId, tpl.id), isNull(bill.deletedAt)))
            .orderBy(sql`${bill.createdAt} desc`)
            .limit(1);
      const proto = newBill ?? existing;
      if (proto && rows.length > 0) {
        const billRows = await tx
          .insert(bill)
          .values(
            rows.map((r) => ({
              householdId: ctx.householdId,
              templateId: tpl.id,
              occurrenceId: r.id,
              name: proto.name,
              dueDate: r.dueDate,
              amount: tpl.amount < 0n ? -tpl.amount : tpl.amount,
              currency: tpl.currency,
              accountId: tpl.accountId,
              categoryId: tpl.categoryId,
              payeeId: tpl.payeeId,
              reminderLeadDays: proto.reminderLeadDays,
            })),
          )
          .returning();
        for (const b of billRows) await helpers.record("bill", b.id, "create", null, b);
      }
    }
  }
  if (tpl.active && (!tpl.generatedThrough || tpl.generatedThrough < to)) {
    await tx
      .update(recurringTemplate)
      .set({ generatedThrough: to, updatedAt: new Date() })
      .where(and(eq(recurringTemplate.id, tpl.id), eq(recurringTemplate.householdId, ctx.householdId)));
  }
  return inserted;
}

/** Remove unposted generated occurrences (and their unpaid system bills). */
async function clearUnposted(tx: Tx, ctx: Context, templateId: string) {
  const open = await tx
    .select({ id: recurringOccurrence.id })
    .from(recurringOccurrence)
    .where(
      and(
        eq(recurringOccurrence.householdId, ctx.householdId),
        eq(recurringOccurrence.templateId, templateId),
        inArray(recurringOccurrence.status, ["scheduled", "pending_confirm"]),
        isNull(recurringOccurrence.transactionId),
      ),
    );
  const ids = open.map((o) => o.id);
  if (ids.length === 0) return;
  await tx
    .delete(bill)
    .where(and(eq(bill.householdId, ctx.householdId), inArray(bill.occurrenceId, ids), eq(bill.status, "upcoming")));
  await tx
    .delete(recurringOccurrence)
    .where(and(eq(recurringOccurrence.householdId, ctx.householdId), inArray(recurringOccurrence.id, ids)));
}

/* ------------------------------------------------------------------ */
/* templates                                                           */
/* ------------------------------------------------------------------ */

export const createTemplate = defineService({
  name: "recurring.create",
  action: "recurring.create",
  write: true,
  input: templateObj,
  async handler(ctx, input, tx, helpers) {
    const row = await insertTemplate(tx, ctx, helpers, input);
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    await generateForTemplate(tx, ctx, helpers, row, 90, today);
    const [fresh] = await tx.select().from(recurringTemplate).where(eq(recurringTemplate.id, row.id));
    return { ...fresh, rule: ruleOf(fresh) };
  },
});

async function loadTemplate(tx: Tx, ctx: Context, id: string): Promise<TemplateRow> {
  const [row] = await tx
    .select()
    .from(recurringTemplate)
    .where(
      and(
        eq(recurringTemplate.id, id),
        eq(recurringTemplate.householdId, ctx.householdId),
        isNull(recurringTemplate.deletedAt),
      ),
    );
  if (!row) throw new NotFoundError("Recurring template not found");
  return row;
}

export const updateTemplate = defineService({
  name: "recurring.update",
  action: "recurring.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: templateFields.name.optional(),
    rule: ruleInput.optional(),
    amountModel: templateFields.amountModel.optional(),
    amount: minorIn.optional(),
    categoryId: z.uuid().nullish(),
    payeeId: z.uuid().nullish(),
    notes: z.string().trim().max(2000).nullish(),
    autoPost: z.boolean().optional(),
    active: z.boolean().optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    const before = await loadTemplate(tx, ctx, input.id);
    await assertCategory(tx, ctx, input.categoryId);
    await assertPayee(tx, ctx, input.payeeId);
    const patch: Partial<typeof recurringTemplate.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.rule) Object.assign(patch, ruleColumns(input.rule));
    if (input.amountModel !== undefined) {
      patch.amountModel = input.amountModel === "estimate" ? "variable" : input.amountModel;
    }
    if (input.amount !== undefined) patch.amount = signedAmount(before.type, input.amount);
    if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
    if (input.payeeId !== undefined) patch.payeeId = input.payeeId;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.autoPost !== undefined) patch.postingMode = input.autoPost ? "auto_post" : "confirm";
    if (input.active !== undefined) patch.active = input.active;

    const regenerate = input.rule !== undefined || input.autoPost !== undefined || input.active !== undefined;
    if (regenerate) {
      await clearUnposted(tx, ctx, before.id);
      patch.generatedThrough = null;
    }
    const [after] = await tx
      .update(recurringTemplate)
      .set(patch)
      .where(and(eq(recurringTemplate.id, before.id), eq(recurringTemplate.householdId, ctx.householdId)))
      .returning();
    await helpers.record("recurring_template", after.id, "update", before, after);

    if (input.amount !== undefined) {
      await tx
        .update(bill)
        .set({ amount: after.amount < 0n ? -after.amount : after.amount, updatedAt: new Date() })
        .where(
          and(
            eq(bill.householdId, ctx.householdId),
            eq(bill.templateId, after.id),
            eq(bill.status, "upcoming"),
            isNull(bill.deletedAt),
          ),
        );
    }
    if (regenerate && after.active) {
      const today = todayInTz(await householdTz(tx, ctx.householdId));
      await generateForTemplate(tx, ctx, helpers, after, 90, today);
    }
    const [fresh] = await tx.select().from(recurringTemplate).where(eq(recurringTemplate.id, after.id));
    return { ...fresh, rule: ruleOf(fresh) };
  },
});

export const deleteTemplate = defineService({
  name: "recurring.delete",
  action: "recurring.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const before = await loadTemplate(tx, ctx, input.id);
    const now = new Date();
    // Unposted generated items are skipped; posted history stays.
    await tx
      .update(recurringOccurrence)
      .set({ status: "skipped", updatedAt: now })
      .where(
        and(
          eq(recurringOccurrence.householdId, ctx.householdId),
          eq(recurringOccurrence.templateId, before.id),
          inArray(recurringOccurrence.status, ["scheduled", "pending_confirm"]),
        ),
      );
    await tx
      .update(bill)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(bill.householdId, ctx.householdId), eq(bill.templateId, before.id), isNull(bill.deletedAt)));
    const [after] = await tx
      .update(recurringTemplate)
      .set({ deletedAt: now, active: false, updatedAt: now })
      .where(and(eq(recurringTemplate.id, before.id), eq(recurringTemplate.householdId, ctx.householdId)))
      .returning();
    await helpers.record("recurring_template", before.id, "delete", before, after);
    return { id: before.id };
  },
});

export const listTemplates = defineService({
  name: "recurring.list",
  action: "recurring.read",
  write: false,
  input: z.object({ includeInactive: z.boolean().default(true) }).default({ includeInactive: true }),
  async handler(ctx, input, tx) {
    const conds = [eq(recurringTemplate.householdId, ctx.householdId), isNull(recurringTemplate.deletedAt)];
    if (!input.includeInactive) conds.push(eq(recurringTemplate.active, true));
    const rows = await tx
      .select()
      .from(recurringTemplate)
      .where(and(...conds))
      .orderBy(asc(recurringTemplate.name));
    return rows.map((r) => ({ ...r, rule: ruleOf(r) }));
  },
});

/* ------------------------------------------------------------------ */
/* generation                                                          */
/* ------------------------------------------------------------------ */

export const generateOccurrences = defineService({
  name: "recurring.generate",
  action: "recurring.generate",
  write: true,
  input: z
    .object({ templateId: z.uuid().optional(), horizonDays: z.number().int().min(1).max(730).default(90) })
    .default({ horizonDays: 90 }),
  async handler(ctx, input, tx, helpers) {
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const conds = [
      eq(recurringTemplate.householdId, ctx.householdId),
      isNull(recurringTemplate.deletedAt),
      eq(recurringTemplate.active, true),
    ];
    if (input.templateId) conds.push(eq(recurringTemplate.id, input.templateId));
    const tpls = await tx
      .select()
      .from(recurringTemplate)
      .where(and(...conds));
    if (input.templateId && tpls.length === 0) throw new NotFoundError("Recurring template not found");
    let created = 0;
    for (const t of tpls) {
      created += (await generateForTemplate(tx, ctx, helpers, t, input.horizonDays, today)).length;
    }
    return { templates: tpls.length, created };
  },
});

/* ------------------------------------------------------------------ */
/* occurrences                                                         */
/* ------------------------------------------------------------------ */

export const listUpcoming = defineService({
  name: "recurring.upcoming",
  action: "recurring.read",
  write: false,
  input: z.object({ days: z.number().int().min(0).max(730).default(30) }).default({ days: 30 }),
  async handler(ctx, input, tx) {
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const rows = await tx
      .select({ o: recurringOccurrence, t: recurringTemplate })
      .from(recurringOccurrence)
      .innerJoin(recurringTemplate, eq(recurringTemplate.id, recurringOccurrence.templateId))
      .where(
        and(
          eq(recurringOccurrence.householdId, ctx.householdId),
          eq(recurringTemplate.householdId, ctx.householdId),
          isNull(recurringTemplate.deletedAt),
          inArray(recurringOccurrence.status, ["scheduled", "pending_confirm"]),
          lte(recurringOccurrence.dueDate, addDays(today, input.days)),
        ),
      )
      .orderBy(asc(recurringOccurrence.dueDate), asc(recurringTemplate.name));
    return rows.map(({ o, t }) => ({
      id: o.id,
      templateId: t.id,
      name: t.name,
      type: t.type,
      dueDate: o.dueDate,
      status: o.status,
      overdue: o.dueDate < today,
      amount: o.amount ?? t.amount,
      amountModel: t.amountModel,
      currency: t.currency,
      accountId: t.accountId,
      transferToAccountId: t.transferToAccountId,
      categoryId: t.categoryId,
      payeeId: t.payeeId,
      postingMode: t.postingMode,
    }));
  },
});

export async function loadOccurrence(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select({ o: recurringOccurrence, t: recurringTemplate })
    .from(recurringOccurrence)
    .innerJoin(recurringTemplate, eq(recurringTemplate.id, recurringOccurrence.templateId))
    .where(
      and(
        eq(recurringOccurrence.id, id),
        eq(recurringOccurrence.householdId, ctx.householdId),
        eq(recurringTemplate.householdId, ctx.householdId),
      ),
    );
  if (!row) throw new NotFoundError("Occurrence not found");
  return row;
}

export const confirmOccurrence = defineService({
  name: "recurring.confirm",
  action: "recurring.confirm",
  write: true,
  input: z.object({
    id: z.uuid(),
    amount: minorIn.optional(),
    date: dateStr.optional(),
    status: z.enum(["pending", "cleared"]).default("pending"),
  }),
  async handler(ctx, input, tx, helpers) {
    const { o, t } = await loadOccurrence(tx, ctx, input.id);
    if (o.status === "posted" || o.status === "skipped") {
      throw new ConflictError(`Occurrence is already ${o.status}`);
    }
    const date = input.date ?? o.dueDate;
    const amount = signedAmount(t.type, input.amount ?? (o.amount ?? t.amount));

    // Services run in their own transaction; link and claim afterwards, undo on lost race.
    let txIds: string[];
    if (t.type === "transfer") {
      if (!t.transferToAccountId) throw new ValidationError("Transfer template has no destination account");
      const res = await createTransfer(ctx, {
        fromAccountId: t.accountId,
        toAccountId: t.transferToAccountId,
        date,
        amountFrom: amount < 0n ? -amount : amount,
        status: input.status,
        notes: t.notes,
      });
      txIds = [res.from.id, res.to.id];
    } else {
      const created = await createTransaction(ctx, {
        accountId: t.accountId,
        date,
        amount,
        type: t.type,
        status: input.status,
        categoryId: t.categoryId ?? null,
        payeeId: t.payeeId ?? null,
        notes: t.notes ?? t.name,
      });
      txIds = [created.id];
    }

    const [claimed] = await tx
      .update(recurringOccurrence)
      .set({ status: "posted", transactionId: txIds[0], amount, updatedAt: new Date() })
      .where(
        and(
          eq(recurringOccurrence.id, o.id),
          eq(recurringOccurrence.householdId, ctx.householdId),
          inArray(recurringOccurrence.status, ["scheduled", "pending_confirm"]),
        ),
      )
      .returning();
    if (!claimed) {
      for (const id of txIds) await deleteTransaction(ctx, { id }).catch(() => undefined);
      throw new ConflictError("Occurrence was handled by someone else");
    }
    await tx
      .update(transaction)
      .set({ recurringOccurrenceId: o.id })
      .where(and(eq(transaction.householdId, ctx.householdId), inArray(transaction.id, txIds)));
    await helpers.record("recurring_occurrence", o.id, "update", o, claimed);
    return { occurrence: claimed, transactionId: txIds[0], transactionIds: txIds };
  },
});

export const skipOccurrence = defineService({
  name: "recurring.skip",
  action: "recurring.update",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const { o } = await loadOccurrence(tx, ctx, input.id);
    if (o.status === "posted") throw new ConflictError("Occurrence is already posted");
    const [after] = await tx
      .update(recurringOccurrence)
      .set({ status: "skipped", updatedAt: new Date() })
      .where(and(eq(recurringOccurrence.id, o.id), eq(recurringOccurrence.householdId, ctx.householdId)))
      .returning();
    await tx
      .update(bill)
      .set({ status: "skipped", updatedAt: new Date() })
      .where(
        and(
          eq(bill.householdId, ctx.householdId),
          eq(bill.occurrenceId, o.id),
          ne(bill.status, "paid"),
          isNull(bill.deletedAt),
        ),
      );
    await helpers.record("recurring_occurrence", o.id, "update", o, after);
    return after;
  },
});

export const editOccurrence = defineService({
  name: "recurring.editOccurrence",
  action: "recurring.update",
  write: true,
  input: z.object({ id: z.uuid(), amount: minorIn.optional(), date: dateStr.optional() }),
  async handler(ctx, input, tx, helpers) {
    const { o, t } = await loadOccurrence(tx, ctx, input.id);
    if (o.status === "posted" || o.status === "skipped") throw new ConflictError(`Occurrence is already ${o.status}`);
    const patch: Partial<typeof recurringOccurrence.$inferInsert> = { updatedAt: new Date() };
    if (input.amount !== undefined) patch.amount = signedAmount(t.type, input.amount);
    if (input.date !== undefined && input.date !== o.dueDate) {
      const [clash] = await tx
        .select({ id: recurringOccurrence.id })
        .from(recurringOccurrence)
        .where(
          and(
            eq(recurringOccurrence.householdId, ctx.householdId),
            eq(recurringOccurrence.templateId, t.id),
            eq(recurringOccurrence.dueDate, input.date),
          ),
        );
      if (clash) throw new ConflictError("Another occurrence already exists on that date");
      patch.dueDate = input.date;
    }
    const [after] = await tx
      .update(recurringOccurrence)
      .set(patch)
      .where(and(eq(recurringOccurrence.id, o.id), eq(recurringOccurrence.householdId, ctx.householdId)))
      .returning();
    const billPatch: Partial<typeof bill.$inferInsert> = { updatedAt: new Date() };
    if (patch.dueDate) billPatch.dueDate = patch.dueDate;
    if (typeof patch.amount === "bigint") billPatch.amount = patch.amount < 0n ? -patch.amount : patch.amount;
    await tx
      .update(bill)
      .set(billPatch)
      .where(and(eq(bill.householdId, ctx.householdId), eq(bill.occurrenceId, o.id), isNull(bill.deletedAt)));
    await helpers.record("recurring_occurrence", o.id, "update", o, after);
    return after;
  },
});

/**
 * Post every auto_post occurrence due on or before `date` (default: household today).
 * Plain function (hourly job): each posting is its own service call, failures are collected.
 */
export async function autopostDue(ctx: Context, opts: { date?: string } = {}) {
  const [hh] = await db
    .select({ tz: household.timezone })
    .from(household)
    .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
  if (!hh) throw new NotFoundError("Household not found");
  const today = opts.date ?? todayInTz(hh.tz);
  const due = await db
    .select({ id: recurringOccurrence.id })
    .from(recurringOccurrence)
    .innerJoin(recurringTemplate, eq(recurringTemplate.id, recurringOccurrence.templateId))
    .where(
      and(
        eq(recurringOccurrence.householdId, ctx.householdId),
        eq(recurringTemplate.householdId, ctx.householdId),
        eq(recurringOccurrence.status, "scheduled"),
        eq(recurringTemplate.postingMode, "auto_post"),
        eq(recurringTemplate.active, true),
        isNull(recurringTemplate.deletedAt),
        lte(recurringOccurrence.dueDate, today),
      ),
    )
    .orderBy(asc(recurringOccurrence.dueDate));
  let posted = 0;
  const failed: { id: string; error: string }[] = [];
  for (const d of due) {
    try {
      await confirmOccurrence(ctx, { id: d.id });
      posted++;
    } catch (e) {
      failed.push({ id: d.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { posted, failed };
}
