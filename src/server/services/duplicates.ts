import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { attachment } from "@/db/schema/ops";
import { duplicateCandidate } from "@/db/schema/categorization";
import { transaction } from "@/db/schema/transactions";
import { MAX_DAYS, scoreDuplicate } from "@/lib/engine/duplicate";
import { todayInTz } from "@/lib/dates";
import { addDays } from "@/lib/engine/cal";
import { household } from "@/db/schema/identity";
import type { Context } from "../context";
import { ConflictError, NotFoundError } from "../errors";
import { defineService } from "../service";

/** PRD 6.13. Same account + exact amount + date within MAX_DAYS + payee trigram similarity >= MIN_SIMILARITY. */
export const MIN_SIMILARITY = 0.4;
const SCAN_DAYS = 120;
const SCAN_LIMIT = 500;

type PairRow = {
  a_id: string;
  a_account: string;
  a_amount: string;
  a_date: string;
  a_payee: string;
  a_created: string;
  b_id: string;
  b_account: string;
  b_amount: string;
  b_date: string;
  b_payee: string;
  b_created: string;
};

const PAYEE_A = sql`coalesce(ap.name, a.raw_payee, '')`;
const PAYEE_B = sql`coalesce(bp.name, b.raw_payee, '')`;

/** Insert one pair, newer transaction first. Existing pair (any status) is left alone. Returns true when created. */
async function insertPair(tx: Tx, ctx: Context, r: PairRow): Promise<boolean> {
  const aNewer = r.a_created > r.b_created || (r.a_created === r.b_created && r.a_id > r.b_id);
  const newer = aNewer
    ? { id: r.a_id, account: r.a_account, amount: r.a_amount, date: r.a_date, payee: r.a_payee }
    : { id: r.b_id, account: r.b_account, amount: r.b_amount, date: r.b_date, payee: r.b_payee };
  const older = aNewer
    ? { id: r.b_id, account: r.b_account, amount: r.b_amount, date: r.b_date, payee: r.b_payee }
    : { id: r.a_id, account: r.a_account, amount: r.a_amount, date: r.a_date, payee: r.a_payee };
  const s = scoreDuplicate(
    { accountId: newer.account, amount: BigInt(newer.amount), date: newer.date, payee: newer.payee },
    { accountId: older.account, amount: BigInt(older.amount), date: older.date, payee: older.payee },
  );
  const rows = await tx
    .insert(duplicateCandidate)
    .values({
      householdId: ctx.householdId,
      transactionId: newer.id,
      otherTransactionId: older.id,
      similarity: s.score.toFixed(4),
    })
    .onConflictDoNothing()
    .returning({ id: duplicateCandidate.id });
  return rows.length > 0;
}

const PAIR_COLUMNS = sql`
  a.id as a_id, a.account_id as a_account, a.amount::text as a_amount, a.date::text as a_date, ${PAYEE_A} as a_payee, to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as a_created,
  b.id as b_id, b.account_id as b_account, b.amount::text as b_amount, b.date::text as b_date, ${PAYEE_B} as b_payee, to_char(b.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as b_created`;

/**
 * Flags existing transactions that look like `transactionId`. Call on create / receipt confirm, inside the
 * caller's tx. Returns how many new candidate rows were created.
 */
export async function checkDuplicates(tx: Tx, ctx: Context, transactionId: string): Promise<number> {
  const rows = (await tx.execute(sql`
    select ${PAIR_COLUMNS}
    from transaction a
    left join payee ap on ap.id = a.payee_id and ap.household_id = a.household_id
    join transaction b
      on b.household_id = a.household_id and b.id <> a.id and b.account_id = a.account_id and b.amount = a.amount
     and b.date between a.date - ${MAX_DAYS}::int and a.date + ${MAX_DAYS}::int
     and b.deleted_at is null and b.type <> 'transfer'
    left join payee bp on bp.id = b.payee_id and bp.household_id = b.household_id
    where a.id = ${transactionId} and a.household_id = ${ctx.householdId}
      and a.deleted_at is null and a.type <> 'transfer'
      and similarity(${PAYEE_A}, ${PAYEE_B}) >= ${MIN_SIMILARITY}
    limit 50`)) as unknown as PairRow[];
  let created = 0;
  for (const r of rows) if (await insertPair(tx, ctx, r)) created++;
  return created;
}

/** Periodic scan over recent existing data (one household). */
export const scanDuplicates = defineService({
  name: "duplicate.scan",
  action: "duplicate.scan",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const [hh] = await tx.select({ tz: household.timezone }).from(household).where(eq(household.id, ctx.householdId));
    const from = addDays(todayInTz(hh?.tz ?? "UTC"), -SCAN_DAYS);
    const rows = (await tx.execute(sql`
      select ${PAIR_COLUMNS}
      from transaction a
      left join payee ap on ap.id = a.payee_id and ap.household_id = a.household_id
      join transaction b
        on b.household_id = a.household_id and b.id > a.id and b.account_id = a.account_id and b.amount = a.amount
       and b.date between a.date - ${MAX_DAYS}::int and a.date + ${MAX_DAYS}::int
       and b.deleted_at is null and b.type <> 'transfer'
      left join payee bp on bp.id = b.payee_id and bp.household_id = b.household_id
      where a.household_id = ${ctx.householdId} and a.deleted_at is null and a.type <> 'transfer' and a.date >= ${from}
        and similarity(${PAYEE_A}, ${PAYEE_B}) >= ${MIN_SIMILARITY}
        and not exists (
          select 1 from duplicate_candidate d
          where d.household_id = a.household_id
            and ((d.transaction_id = a.id and d.other_transaction_id = b.id) or (d.transaction_id = b.id and d.other_transaction_id = a.id)))
      limit ${SCAN_LIMIT}`)) as unknown as PairRow[];
    let created = 0;
    for (const r of rows) if (await insertPair(tx, ctx, r)) created++;
    return { checked: rows.length, created };
  },
});

export type DuplicateView = {
  candidateId: string;
  similarity: number;
  other: { id: string; date: string; amount: string; currency: string; payee: string | null; accountId: string; createdAt: Date };
  /** True when the transaction asked about is the newer of the pair (the one merge would remove). */
  isNewer: boolean;
};

/** Open candidates involving a transaction. */
export const listDuplicates = defineService({
  name: "duplicate.list",
  action: "duplicate.read",
  write: false,
  input: z.object({ transactionId: z.uuid() }),
  async handler(ctx, input, tx) {
    const cands = await tx
      .select()
      .from(duplicateCandidate)
      .where(
        and(
          eq(duplicateCandidate.householdId, ctx.householdId),
          eq(duplicateCandidate.status, "open"),
          or(
            eq(duplicateCandidate.transactionId, input.transactionId),
            eq(duplicateCandidate.otherTransactionId, input.transactionId),
          ),
        ),
      )
      .orderBy(desc(duplicateCandidate.createdAt));
    const out: DuplicateView[] = [];
    for (const c of cands) {
      const isNewer = c.transactionId === input.transactionId;
      const otherId = isNewer ? c.otherTransactionId : c.transactionId;
      const [o] = await tx
        .select()
        .from(transaction)
        .where(and(eq(transaction.id, otherId), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
      if (!o) continue;
      out.push({
        candidateId: c.id,
        similarity: Number(c.similarity ?? 0),
        isNewer,
        other: {
          id: o.id,
          date: o.date,
          amount: o.amount.toString(),
          currency: o.currency,
          payee: o.rawPayee,
          accountId: o.accountId,
          createdAt: o.createdAt,
        },
      });
    }
    return out;
  },
});

/** merge = soft delete the newer transaction, move its attachments to the older one. */
export const resolveDuplicate = defineService({
  name: "duplicate.resolve",
  action: "duplicate.update",
  write: true,
  input: z.object({ candidateId: z.uuid(), action: z.enum(["merge", "keep_both", "dismiss"]) }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(duplicateCandidate)
      .where(and(eq(duplicateCandidate.id, input.candidateId), eq(duplicateCandidate.householdId, ctx.householdId)));
    if (!before) throw new NotFoundError("Duplicate not found");
    if (before.status !== "open") throw new ConflictError("Already resolved");

    const now = new Date();
    let removedId: string | null = null;
    if (input.action === "merge") {
      const txs = await tx
        .select()
        .from(transaction)
        .where(
          and(
            eq(transaction.householdId, ctx.householdId),
            inArray(transaction.id, [before.transactionId, before.otherTransactionId]),
            isNull(transaction.deletedAt),
          ),
        );
      if (txs.length !== 2) throw new ConflictError("One of the transactions no longer exists");
      const [older, newer] = [...txs].sort((x, y) =>
        x.createdAt.getTime() !== y.createdAt.getTime() ? x.createdAt.getTime() - y.createdAt.getTime() : x.id < y.id ? -1 : 1,
      );
      removedId = newer.id;
      const [after] = await tx
        .update(transaction)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(transaction.id, newer.id), eq(transaction.householdId, ctx.householdId)))
        .returning();
      await record("transaction", newer.id, "delete", newer, after);
      await tx
        .update(attachment)
        .set({ transactionId: older.id })
        .where(and(eq(attachment.householdId, ctx.householdId), eq(attachment.transactionId, newer.id)));
      // Other open flags that involve the removed row are moot.
      await tx
        .update(duplicateCandidate)
        .set({ status: "dismissed", resolvedAt: now })
        .where(
          and(
            eq(duplicateCandidate.householdId, ctx.householdId),
            eq(duplicateCandidate.status, "open"),
            or(eq(duplicateCandidate.transactionId, newer.id), eq(duplicateCandidate.otherTransactionId, newer.id)),
          ),
        );
    }

    const status = input.action === "merge" ? "merged" : input.action === "keep_both" ? "kept_both" : "dismissed";
    const [after] = await tx
      .update(duplicateCandidate)
      .set({ status, resolvedAt: now })
      .where(and(eq(duplicateCandidate.id, before.id), eq(duplicateCandidate.householdId, ctx.householdId)))
      .returning();
    await record("duplicate_candidate", before.id, "update", before, after);
    return { status, removedTransactionId: removedId };
  },
});
