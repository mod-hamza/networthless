import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { bill, recurringOccurrence, recurringTemplate } from "@/db/schema/recurring";
import { transaction } from "@/db/schema/transactions";
import { addDays, diffDays } from "@/lib/engine/cal";
import { todayInTz } from "@/lib/dates";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import {
  assertCategory,
  assertPayee,
  dateStr,
  generateForTemplate,
  householdTz,
  insertTemplate,
  loadAccount,
  minorIn,
  templateFields,
} from "./recurring";
import { createTransaction } from "./transactions";

export const DEFAULT_LEAD_DAYS = [7, 3, 1];
const leadDays = z.array(z.number().int().min(0).max(365)).max(10);

export type BillView = "upcoming" | "due" | "overdue" | "paid" | "skipped";

/** Display status: unpaid bills are due today, overdue before today, upcoming after. */
export function billView(status: string, dueDate: string, today: string): BillView {
  if (status === "paid") return "paid";
  if (status === "skipped") return "skipped";
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "due";
  return "upcoming";
}

async function loadBill(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(bill)
    .where(and(eq(bill.id, id), eq(bill.householdId, ctx.householdId), isNull(bill.deletedAt)));
  if (!row) throw new NotFoundError("Bill not found");
  return row;
}

/**
 * Create a bill. Three shapes:
 * - `rule` + template fields: creates a linked expense template and one bill per generated occurrence (90 days).
 * - `templateId`: links an existing expense template.
 * - `dueDate` (no rule): one-off bill.
 */
export const createBill = defineService({
  name: "bill.create",
  action: "bill.create",
  write: true,
  input: z.object({
    name: templateFields.name,
    amount: minorIn,
    accountId: z.uuid().nullish(),
    categoryId: z.uuid().nullish(),
    payeeId: z.uuid().nullish(),
    notes: templateFields.notes,
    autoPost: z.boolean().default(false),
    reminderLeadDays: leadDays.default(DEFAULT_LEAD_DAYS),
    rule: templateFields.rule.optional(),
    templateId: z.uuid().optional(),
    dueDate: dateStr.optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    const abs = input.amount < 0n ? -input.amount : input.amount;
    if (abs === 0n) throw new ValidationError("Amount must not be zero");
    const modes = [input.rule, input.templateId, input.dueDate].filter((v) => v !== undefined).length;
    if (modes !== 1) throw new ValidationError("Pass exactly one of rule, templateId or dueDate");
    const leads = [...new Set(input.reminderLeadDays)].sort((a, b) => b - a);
    const today = todayInTz(await householdTz(tx, ctx.householdId));

    if (input.rule) {
      if (!input.accountId) throw new ValidationError("A recurring bill needs an account");
      const tpl = await insertTemplate(tx, ctx, helpers, {
        name: input.name,
        type: "expense",
        rule: input.rule,
        amountModel: "fixed",
        amount: abs,
        accountId: input.accountId,
        toAccountId: null,
        categoryId: input.categoryId,
        payeeId: input.payeeId,
        notes: input.notes,
        autoPost: input.autoPost,
      });
      await generateForTemplate(tx, ctx, helpers, tpl, 90, today, { name: input.name, reminderLeadDays: leads });
      return tx
        .select()
        .from(bill)
        .where(and(eq(bill.householdId, ctx.householdId), eq(bill.templateId, tpl.id), isNull(bill.deletedAt)))
        .orderBy(asc(bill.dueDate));
    }

    let tplId: string | null = null;
    let currency: string | null = null;
    let accountId = input.accountId ?? null;
    if (input.templateId) {
      const [tpl] = await tx
        .select()
        .from(recurringTemplate)
        .where(
          and(
            eq(recurringTemplate.id, input.templateId),
            eq(recurringTemplate.householdId, ctx.householdId),
            isNull(recurringTemplate.deletedAt),
          ),
        );
      if (!tpl) throw new NotFoundError("Recurring template not found");
      if (tpl.type !== "expense") throw new ValidationError("Only expense templates can be bills");
      tplId = tpl.id;
      currency = tpl.currency;
      accountId = tpl.accountId;
      const open = await tx
        .select()
        .from(recurringOccurrence)
        .where(
          and(
            eq(recurringOccurrence.householdId, ctx.householdId),
            eq(recurringOccurrence.templateId, tpl.id),
            inArray(recurringOccurrence.status, ["scheduled", "pending_confirm"]),
          ),
        );
      const rows = [];
      for (const o of open) {
        const [b] = await tx
          .insert(bill)
          .values({
            householdId: ctx.householdId,
            templateId: tpl.id,
            occurrenceId: o.id,
            name: input.name,
            dueDate: o.dueDate,
            amount: abs,
            currency: tpl.currency,
            accountId: tpl.accountId,
            categoryId: input.categoryId ?? tpl.categoryId,
            payeeId: input.payeeId ?? tpl.payeeId,
            reminderLeadDays: leads,
          })
          .returning();
        await helpers.record("bill", b.id, "create", null, b);
        rows.push(b);
      }
      return rows;
    }

    // One-off
    if (!accountId) throw new ValidationError("A one-off bill needs an account");
    const acct = await loadAccount(tx, ctx, accountId);
    currency = acct.currency;
    await assertCategory(tx, ctx, input.categoryId);
    await assertPayee(tx, ctx, input.payeeId);
    const [b] = await tx
      .insert(bill)
      .values({
        householdId: ctx.householdId,
        templateId: tplId,
        name: input.name,
        dueDate: input.dueDate!,
        amount: abs,
        currency,
        accountId,
        categoryId: input.categoryId ?? null,
        payeeId: input.payeeId ?? null,
        reminderLeadDays: leads,
      })
      .returning();
    await helpers.record("bill", b.id, "create", null, b);
    return [b];
  },
});

/** Bills with computed status. Recurring bills show only their next unpaid instance unless `all`. */
export const listBills = defineService({
  name: "bill.list",
  action: "bill.read",
  write: false,
  input: z
    .object({ includePaid: z.boolean().default(false), all: z.boolean().default(false) })
    .default({ includePaid: false, all: false }),
  async handler(ctx, input, tx) {
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const rows = await tx
      .select()
      .from(bill)
      .where(and(eq(bill.householdId, ctx.householdId), isNull(bill.deletedAt)))
      .orderBy(asc(bill.dueDate), asc(bill.name));
    const out: ((typeof rows)[number] & { view: BillView; daysUntilDue: number })[] = [];
    const seenTemplates = new Set<string>();
    for (const r of rows) {
      const view = billView(r.status, r.dueDate, today);
      if (view === "skipped") continue;
      if (view === "paid") {
        if (input.includePaid) out.push({ ...r, view, daysUntilDue: diffDays(r.dueDate, today) });
        continue;
      }
      if (!input.all && r.templateId) {
        if (seenTemplates.has(r.templateId)) continue;
        seenTemplates.add(r.templateId);
      }
      out.push({ ...r, view, daysUntilDue: diffDays(r.dueDate, today) });
    }
    return out;
  },
});

export const markPaid = defineService({
  name: "bill.markPaid",
  action: "bill.update",
  write: true,
  input: z.object({
    billId: z.uuid(),
    occurrenceId: z.uuid().optional(),
    /** Link an existing transaction instead of creating one. */
    transactionId: z.uuid().optional(),
    accountId: z.uuid().optional(),
    amount: minorIn.optional(),
    date: dateStr.optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    const b = await loadBill(tx, ctx, input.billId);
    if (b.status === "paid") throw new ConflictError("Bill is already paid");
    const occId = input.occurrenceId ?? b.occurrenceId;
    let occ: typeof recurringOccurrence.$inferSelect | undefined;
    if (occId) {
      [occ] = await tx
        .select()
        .from(recurringOccurrence)
        .where(and(eq(recurringOccurrence.id, occId), eq(recurringOccurrence.householdId, ctx.householdId)));
      if (!occ) throw new NotFoundError("Occurrence not found");
    }

    let txId = input.transactionId ?? occ?.transactionId ?? null;
    if (input.transactionId) {
      const [t] = await tx
        .select({ id: transaction.id })
        .from(transaction)
        .where(
          and(
            eq(transaction.id, input.transactionId),
            eq(transaction.householdId, ctx.householdId),
            isNull(transaction.deletedAt),
          ),
        );
      if (!t) throw new NotFoundError("Transaction not found");
    }
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    if (!txId) {
      const accountId = input.accountId ?? b.accountId;
      if (!accountId) throw new ValidationError("Pass an account to create the payment");
      const magnitude = input.amount !== undefined ? (input.amount < 0n ? -input.amount : input.amount) : b.amount;
      const created = await createTransaction(ctx, {
        accountId,
        date: input.date ?? today,
        amount: -magnitude,
        type: "expense",
        status: "cleared",
        categoryId: b.categoryId ?? null,
        payeeId: b.payeeId ?? null,
        notes: b.name,
      });
      txId = created.id;
    }

    const now = new Date();
    const [after] = await tx
      .update(bill)
      .set({ status: "paid", paidTransactionId: txId, paidAt: now, updatedAt: now })
      .where(and(eq(bill.id, b.id), eq(bill.householdId, ctx.householdId), ne(bill.status, "paid")))
      .returning();
    if (!after) throw new ConflictError("Bill is already paid");
    if (occ && occ.status !== "posted" && occ.status !== "skipped") {
      await tx
        .update(recurringOccurrence)
        .set({ status: "posted", transactionId: txId, updatedAt: now })
        .where(and(eq(recurringOccurrence.id, occ.id), eq(recurringOccurrence.householdId, ctx.householdId)));
    }
    await tx
      .update(transaction)
      .set({ recurringOccurrenceId: occ?.id ?? null })
      .where(and(eq(transaction.id, txId), eq(transaction.householdId, ctx.householdId)));
    await helpers.record("bill", b.id, "update", b, after);
    return after;
  },
});

export type DueReminder = { billId: string; leadDays: number; name: string; dueDate: string; amount: bigint; currency: string };

/**
 * Reminders that fire on `date` (default: household today): unpaid bills whose due date minus a
 * lead day equals `date`. Sending is the caller's job.
 */
export const dueReminders = defineService({
  name: "bill.dueReminders",
  action: "bill.read",
  write: false,
  input: z.object({ date: dateStr.optional() }).default({}),
  async handler(ctx, input, tx): Promise<DueReminder[]> {
    const date = input.date ?? todayInTz(await householdTz(tx, ctx.householdId));
    const rows = await tx
      .select()
      .from(bill)
      .where(and(eq(bill.householdId, ctx.householdId), isNull(bill.deletedAt), eq(bill.status, "upcoming")));
    const out: DueReminder[] = [];
    for (const r of rows) {
      for (const lead of r.reminderLeadDays) {
        if (addDays(r.dueDate, -lead) === date) {
          out.push({
            billId: r.id,
            leadDays: lead,
            name: r.name,
            dueDate: r.dueDate,
            amount: r.amount,
            currency: r.currency,
          });
        }
      }
    }
    return out;
  },
});
