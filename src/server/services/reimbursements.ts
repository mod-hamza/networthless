import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { transaction } from "@/db/schema/transactions";
import type { Context } from "../context";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

const minorIn = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v))
  .refine((v) => v > 0n, "Amount must be positive");

async function loadTx(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(transaction)
    .where(and(eq(transaction.id, id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
  if (!row) throw new NotFoundError("Transaction not found");
  return row;
}

/** Expected reimbursement in minor units; defaults to the full expense. */
export function expectedOf(row: { amount: bigint; customFields: Record<string, unknown> }): bigint {
  const v = row.customFields.reimbursementExpected;
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  return row.amount < 0n ? -row.amount : row.amount;
}

export const markReimbursable = defineService({
  name: "reimbursement.mark",
  action: "transaction.update",
  write: true,
  input: z.object({ transactionId: z.uuid(), expectedAmount: minorIn }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadTx(tx, ctx, input.transactionId);
    if (before.type !== "expense" || before.amount >= 0n) throw new ValidationError("Only expenses can be reimbursable");
    if (before.reimbursementStatus === "received") throw new ConflictError("Already reimbursed");
    if (input.expectedAmount > -before.amount) throw new ValidationError("Expected amount exceeds the expense");
    const [after] = await tx
      .update(transaction)
      .set({
        reimbursable: true,
        reimbursementStatus: "expected",
        customFields: { ...before.customFields, reimbursementExpected: input.expectedAmount.toString() },
        updatedAt: new Date(),
      })
      .where(and(eq(transaction.id, input.transactionId), eq(transaction.householdId, ctx.householdId)))
      .returning();
    await record("transaction", input.transactionId, "update", before, after);
    return after;
  },
});

export const matchReimbursement = defineService({
  name: "reimbursement.match",
  action: "transaction.update",
  write: true,
  input: z.object({ transactionId: z.uuid(), incomingTransactionId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadTx(tx, ctx, input.transactionId);
    if (before.reimbursementStatus !== "expected") throw new ConflictError("Transaction is not awaiting reimbursement");
    const incoming = await loadTx(tx, ctx, input.incomingTransactionId);
    if (incoming.id === before.id) throw new ValidationError("Pick a different transaction");
    if (incoming.type === "transfer" || incoming.amount <= 0n) throw new ValidationError("Match an incoming payment");
    if (incoming.currency !== before.currency) throw new ValidationError("Currencies differ");
    const [used] = await tx
      .select({ id: transaction.id })
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          sql`${transaction.customFields}->>'reimbursedBy' = ${incoming.id}`,
        ),
      )
      .limit(1);
    if (used) throw new ConflictError("That payment already reimbursed another expense");
    const [after] = await tx
      .update(transaction)
      .set({
        reimbursementStatus: "received",
        reimbursedAmount: incoming.amount,
        customFields: { ...before.customFields, reimbursedBy: incoming.id },
        updatedAt: new Date(),
      })
      .where(and(eq(transaction.id, before.id), eq(transaction.householdId, ctx.householdId)))
      .returning();
    await record("transaction", before.id, "update", before, after);
    return after;
  },
});

/** Reimbursable expenses still awaiting money: the receivables list. */
export const listOutstandingReimbursements = defineService({
  name: "reimbursement.listOutstanding",
  action: "transaction.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          eq(transaction.reimbursementStatus, "expected"),
        ),
      )
      .orderBy(desc(transaction.date));
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      currency: r.currency,
      accountId: r.accountId,
      description: r.notes ?? r.rawPayee ?? "Expense",
      amount: r.amount,
      expected: expectedOf(r),
    }));
  },
});

/** Recent incoming transactions in a currency, to pick a match from. */
export const listMatchCandidates = defineService({
  name: "reimbursement.candidates",
  action: "transaction.read",
  write: false,
  input: z.object({ currency: z.string().length(3) }),
  async handler(ctx, input, tx) {
    const rows = await tx
      .select()
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          eq(transaction.currency, input.currency),
          sql`${transaction.amount} > 0`,
          sql`${transaction.type} <> 'transfer'`,
        ),
      )
      .orderBy(desc(transaction.date))
      .limit(30);
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      amount: r.amount,
      currency: r.currency,
      description: r.notes ?? r.rawPayee ?? "Income",
    }));
  },
});
