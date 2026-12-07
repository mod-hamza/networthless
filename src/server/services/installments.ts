import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import {
  FREQUENCIES,
  installmentPayment,
  installmentPlan,
} from "@/db/schema/recurring";
import { transaction } from "@/db/schema/transactions";
import { todayInTz } from "@/lib/dates";
import { occurrences } from "@/lib/engine/recurrence";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { assertCategory, assertPayee, dateStr, householdTz, loadAccount, minorIn } from "./recurring";
import { createTransaction } from "./transactions";

/** Split `total` into `count` parts; the remainder goes to the last payment. */
export function splitInstallments(total: bigint, count: number): bigint[] {
  const n = BigInt(count);
  const base = total / n;
  const rest = total - base * n;
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? base + rest : base));
}

async function loadPlan(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(installmentPlan)
    .where(
      and(eq(installmentPlan.id, id), eq(installmentPlan.householdId, ctx.householdId), isNull(installmentPlan.deletedAt)),
    );
  if (!row) throw new NotFoundError("Installment plan not found");
  return row;
}

/**
 * Create a plan. Payments sum to total + fee: the total is split evenly over `paymentCount`
 * dates with the remainder in the last payment; a fee, when given, is added to the first payment.
 */
export const createInstallmentPlan = defineService({
  name: "installment.create",
  action: "installment.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1).max(120),
    totalAmount: minorIn,
    paymentCount: z.number().int().min(1).max(600),
    frequency: z.enum(FREQUENCIES).default("monthly"),
    intervalCount: z.number().int().min(1).max(1000).default(1),
    firstDate: dateStr,
    accountId: z.uuid(),
    categoryId: z.uuid().nullish(),
    payeeId: z.uuid().nullish(),
    feeAmount: minorIn.nullish(),
    interestRate: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "Rate must be a decimal")
      .nullish(),
  }),
  async handler(ctx, input, tx, helpers) {
    const total = input.totalAmount < 0n ? -input.totalAmount : input.totalAmount;
    if (total === 0n) throw new ValidationError("Total must not be zero");
    const fee = input.feeAmount ? (input.feeAmount < 0n ? -input.feeAmount : input.feeAmount) : 0n;
    const acct = await loadAccount(tx, ctx, input.accountId);
    await assertCategory(tx, ctx, input.categoryId);
    await assertPayee(tx, ctx, input.payeeId);
    const dates = occurrences(
      { freq: input.frequency, interval: input.intervalCount, start: input.firstDate, count: input.paymentCount },
      input.firstDate,
      "9999-12-31",
    );
    if (dates.length !== input.paymentCount) throw new ValidationError("Could not schedule that many payments");
    const amounts = splitInstallments(total, input.paymentCount);
    amounts[0] += fee;

    const [plan] = await tx
      .insert(installmentPlan)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        totalAmount: total,
        currency: acct.currency,
        paymentCount: input.paymentCount,
        frequency: input.frequency,
        intervalCount: input.intervalCount,
        firstDate: input.firstDate,
        accountId: input.accountId,
        categoryId: input.categoryId ?? null,
        payeeId: input.payeeId ?? null,
        feeAmount: fee > 0n ? fee : null,
        interestRate: input.interestRate ?? null,
      })
      .returning();
    const payments = await tx
      .insert(installmentPayment)
      .values(
        dates.map((d, i) => ({
          householdId: ctx.householdId,
          planId: plan.id,
          sequence: i + 1,
          dueDate: d,
          amount: amounts[i],
        })),
      )
      .returning();
    await helpers.record("installment_plan", plan.id, "create", null, plan);
    return { ...plan, payments: payments.sort((a, b) => a.sequence - b.sequence) };
  },
});

export const listInstallmentPlans = defineService({
  name: "installment.list",
  action: "installment.read",
  write: false,
  input: z.object({ includeArchived: z.boolean().default(false) }).default({ includeArchived: false }),
  async handler(ctx, input, tx) {
    const conds = [eq(installmentPlan.householdId, ctx.householdId), isNull(installmentPlan.deletedAt)];
    if (!input.includeArchived) conds.push(eq(installmentPlan.status, "active"));
    const plans = await tx
      .select()
      .from(installmentPlan)
      .where(and(...conds))
      .orderBy(asc(installmentPlan.firstDate), asc(installmentPlan.name));
    if (plans.length === 0) return [];
    const pays = await tx
      .select()
      .from(installmentPayment)
      .where(
        and(
          eq(installmentPayment.householdId, ctx.householdId),
          inArray(
            installmentPayment.planId,
            plans.map((p) => p.id),
          ),
        ),
      )
      .orderBy(asc(installmentPayment.sequence));
    return plans.map((p) => {
      const mine = pays.filter((x) => x.planId === p.id);
      const open = mine.filter((x) => x.status === "scheduled");
      return {
        ...p,
        payments: mine,
        paidCount: mine.filter((x) => x.status === "paid").length,
        remainingBalance: open.reduce((s, x) => s + x.amount, 0n),
        nextPayment: open[0] ?? null,
      };
    });
  },
});

/** Mark plans whose payments are all settled (paid or skipped) completed. Returns archived ids. */
export async function archiveCompletedIn(tx: Tx, householdId: string, helpers?: Helpers, onlyPlan?: string) {
  const conds = [
    eq(installmentPlan.householdId, householdId),
    eq(installmentPlan.status, "active"),
    isNull(installmentPlan.deletedAt),
  ];
  if (onlyPlan) conds.push(eq(installmentPlan.id, onlyPlan));
  const plans = await tx
    .select()
    .from(installmentPlan)
    .where(and(...conds));
  const archived: string[] = [];
  for (const p of plans) {
    const open = await tx
      .select({ id: installmentPayment.id })
      .from(installmentPayment)
      .where(
        and(
          eq(installmentPayment.householdId, householdId),
          eq(installmentPayment.planId, p.id),
          eq(installmentPayment.status, "scheduled"),
        ),
      )
      .limit(1);
    if (open.length > 0) continue;
    const [after] = await tx
      .update(installmentPlan)
      .set({ status: "completed", updatedAt: new Date() })
      .where(and(eq(installmentPlan.id, p.id), eq(installmentPlan.householdId, householdId)))
      .returning();
    await helpers?.record("installment_plan", p.id, "update", p, after);
    archived.push(p.id);
  }
  return archived;
}

export const markPaymentPosted = defineService({
  name: "installment.markPosted",
  action: "installment.update",
  write: true,
  input: z.object({
    paymentId: z.uuid(),
    /** Link an existing transaction; else one is created on the plan account. */
    transactionId: z.uuid().optional(),
    date: dateStr.optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    const [pay] = await tx
      .select()
      .from(installmentPayment)
      .where(and(eq(installmentPayment.id, input.paymentId), eq(installmentPayment.householdId, ctx.householdId)));
    if (!pay) throw new NotFoundError("Payment not found");
    if (pay.status !== "scheduled") throw new ConflictError(`Payment is already ${pay.status}`);
    const plan = await loadPlan(tx, ctx, pay.planId);

    let txId = input.transactionId ?? null;
    if (txId) {
      const [t] = await tx
        .select({ id: transaction.id })
        .from(transaction)
        .where(
          and(eq(transaction.id, txId), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)),
        );
      if (!t) throw new NotFoundError("Transaction not found");
    } else {
      const today = todayInTz(await householdTz(tx, ctx.householdId));
      const created = await createTransaction(ctx, {
        accountId: plan.accountId,
        date: input.date ?? today,
        amount: -pay.amount,
        type: "expense",
        status: "cleared",
        categoryId: plan.categoryId ?? null,
        payeeId: plan.payeeId ?? null,
        notes: `${plan.name} (${pay.sequence}/${plan.paymentCount})`,
      });
      txId = created.id;
    }
    const [after] = await tx
      .update(installmentPayment)
      .set({ status: "paid", transactionId: txId, updatedAt: new Date() })
      .where(
        and(
          eq(installmentPayment.id, pay.id),
          eq(installmentPayment.householdId, ctx.householdId),
          ne(installmentPayment.status, "paid"),
        ),
      )
      .returning();
    if (!after) throw new ConflictError("Payment is already paid");
    await helpers.record("installment_payment", pay.id, "update", pay, after);
    const archived = await archiveCompletedIn(tx, ctx.householdId, helpers, plan.id);
    return { payment: after, transactionId: txId, planCompleted: archived.length > 0 };
  },
});

export const archiveCompletedPlans = defineService({
  name: "installment.archive",
  action: "installment.update",
  write: true,
  input: z.object({}).default({}),
  async handler(ctx, _input, tx, helpers) {
    return { archived: await archiveCompletedIn(tx, ctx.householdId, helpers) };
  },
});
