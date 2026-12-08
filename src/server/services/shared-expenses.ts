import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { contact, project, SPLIT_MODES, settlement, sharedExpense, sharedExpenseShare } from "@/db/schema/shared";
import { todayInTz } from "@/lib/dates";
import { contactBalances, splitExpense, type SplitParticipant, type SplitShare } from "@/lib/engine/split";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { createTransaction, deleteTransaction } from "./transactions";

const OWNER = "me";

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Invalid date");

const minorIn = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")])
  .transform((v) => BigInt(v));
const positiveMinor = minorIn.refine((v) => v > 0n, "Amount must be positive");
const currencyCode = z
  .string()
  .trim()
  .length(3)
  .transform((v) => v.toUpperCase());
const partyId = z.union([z.literal(OWNER), z.uuid()]);

/** Split note marking a row as money owed to the owner, not the owner's spending. */
export const RECEIVABLE_PREFIX = "receivable:";

async function assertContacts(tx: Tx, ctx: Context, ids: string[]) {
  const want = [...new Set(ids.filter((x) => x !== OWNER))];
  if (want.length === 0) return;
  const rows = await tx
    .select({ id: contact.id })
    .from(contact)
    .where(and(eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt), inArray(contact.id, want)));
  if (rows.length !== want.length) throw new NotFoundError("Contact not found");
}

export type Flow = {
  expenses: { id: string; date: string; description: string; currency: string; payerId: string; shares: SplitShare[]; createdAt: Date }[];
  settlements: { id: string; contactId: string; currency: string; amount: bigint; date: string; note: string | null; createdAt: Date }[];
};

async function loadFlow(tx: Tx, ctx: Context): Promise<Flow> {
  const exps = await tx
    .select()
    .from(sharedExpense)
    .where(and(eq(sharedExpense.householdId, ctx.householdId), isNull(sharedExpense.deletedAt)));
  const shares = exps.length
    ? await tx
        .select()
        .from(sharedExpenseShare)
        .where(
          and(
            eq(sharedExpenseShare.householdId, ctx.householdId),
            inArray(
              sharedExpenseShare.sharedExpenseId,
              exps.map((e) => e.id),
            ),
          ),
        )
    : [];
  const by = new Map<string, SplitShare[]>();
  for (const s of shares) {
    const list = by.get(s.sharedExpenseId) ?? [];
    list.push({ id: s.contactId ?? OWNER, amount: s.amount });
    by.set(s.sharedExpenseId, list);
  }
  const sets = await tx
    .select()
    .from(settlement)
    .where(and(eq(settlement.householdId, ctx.householdId), isNull(settlement.deletedAt)));
  return {
    expenses: exps.map((e) => ({
      id: e.id,
      date: e.date,
      description: e.description,
      currency: e.currency,
      payerId: e.payerContactId ?? OWNER,
      shares: by.get(e.id) ?? [],
      createdAt: e.createdAt,
    })),
    settlements: sets.map((s) => ({
      id: s.id,
      contactId: s.contactId,
      currency: s.currency,
      amount: s.amount,
      date: s.date,
      note: s.note,
      createdAt: s.createdAt,
    })),
  };
}

function balancesOf(flow: Flow) {
  return contactBalances(OWNER, flow.expenses, flow.settlements);
}

/* ------------------------------------------------------------------ */

export const createSharedExpense = defineService({
  name: "sharedExpense.create",
  action: "sharedExpense.create",
  write: true,
  input: z.object({
    /** "me" or a contact id. */
    payer: partyId,
    total: positiveMinor,
    currency: currencyCode,
    date: dateStr,
    description: z.string().trim().min(1).max(200),
    categoryId: z.uuid().nullable().optional(),
    projectId: z.uuid().nullable().optional(),
    /** Required when the owner paid. Account currency must equal `currency`. */
    accountId: z.uuid().optional(),
    splitMode: z.enum(SPLIT_MODES).default("equal"),
    /**
     * value: exact = minor units; percent = percent (25 or "33.33"); shares = integer weight. Ignored for equal.
     * contactId "me" is the owner.
     */
    participants: z
      .array(z.object({ contactId: partyId, value: z.union([z.number(), z.string()]).optional() }))
      .min(1)
      .max(50),
  }),
  async handler(ctx, input, tx, { record }) {
    await assertContacts(tx, ctx, [input.payer, ...input.participants.map((p) => p.contactId)]);
    if (input.projectId) {
      const [p] = await tx
        .select({ id: project.id })
        .from(project)
        .where(and(eq(project.id, input.projectId), eq(project.householdId, ctx.householdId), isNull(project.deletedAt)));
      if (!p) throw new NotFoundError("Project not found");
    }
    if (input.payer === OWNER && !input.accountId) throw new ValidationError("Pick the account you paid from");

    const parts: SplitParticipant[] = input.participants.map((p) => {
      const base: SplitParticipant = { id: p.contactId };
      if (input.splitMode === "exact") {
        const v = String(p.value ?? "");
        if (!/^\d+$/.test(v)) throw new ValidationError("Exact amounts must be whole minor units");
        base.amount = BigInt(v);
      } else if (input.splitMode === "percent") {
        const n = Number(p.value);
        if (!Number.isFinite(n) || n < 0) throw new ValidationError("Invalid percentage");
        base.percentBps = Math.round(n * 100);
      } else if (input.splitMode === "shares") {
        const n = Number(p.value);
        if (!Number.isInteger(n) || n < 0) throw new ValidationError("Shares must be whole numbers");
        base.shares = n;
      }
      return base;
    });
    let shares: SplitShare[];
    try {
      shares = splitExpense(input.total, input.splitMode, parts);
    } catch (e) {
      if (e instanceof RangeError) throw new ValidationError(e.message);
      throw e;
    }

    // Owner paid: one real expense for the total. Only the owner's share is spending; the rest is a receivable.
    let transactionId: string | null = null;
    if (input.payer === OWNER) {
      const [acct] = await tx
        .select()
        .from(account)
        .where(and(eq(account.id, input.accountId!), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
      if (!acct) throw new NotFoundError("Account not found");
      if (acct.currency !== input.currency) throw new ValidationError("Account currency must match the expense currency");
      const splits = shares
        .filter((s) => s.amount !== 0n)
        .map((s) =>
          s.id === OWNER
            ? {
                categoryId: input.categoryId ?? null,
                amount: -s.amount,
                projectId: input.projectId ?? null,
                excludeFromBudget: false,
              }
            : {
                categoryId: null,
                amount: -s.amount,
                note: `${RECEIVABLE_PREFIX}${s.id}`,
                projectId: null,
                excludeFromBudget: true,
              },
        );
      if (splits.length === 0) throw new ValidationError("Total must be greater than zero");
      const created = await createTransaction(ctx, {
        accountId: input.accountId!,
        date: input.date,
        amount: -input.total,
        type: "expense",
        rawPayee: input.description,
        notes: input.description,
        splits,
      });
      transactionId = created.id;
    }

    try {
      const [exp] = await tx
        .insert(sharedExpense)
        .values({
          householdId: ctx.householdId,
          transactionId,
          payerContactId: input.payer === OWNER ? null : input.payer,
          description: input.description,
          date: input.date,
          totalAmount: input.total,
          currency: input.currency,
          splitMode: input.splitMode,
        })
        .returning();
      const rows = await tx
        .insert(sharedExpenseShare)
        .values(
          shares.map((s, i) => ({
            householdId: ctx.householdId,
            sharedExpenseId: exp.id,
            contactId: s.id === OWNER ? null : s.id,
            amount: s.amount,
            percent: input.splitMode === "percent" ? ((parts[i]!.percentBps ?? 0) / 100).toFixed(4) : null,
            shares: input.splitMode === "shares" ? (parts[i]!.shares ?? null) : null,
          })),
        )
        .returning();
      await record("shared_expense", exp.id, "create", null, { ...exp, shares: rows });
      return { ...exp, shares: rows };
    } catch (e) {
      if (transactionId) await deleteTransaction(ctx, { id: transactionId }).catch(() => undefined);
      throw e;
    }
  },
});

export const deleteSharedExpense = defineService({
  name: "sharedExpense.delete",
  action: "sharedExpense.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(sharedExpense)
      .where(and(eq(sharedExpense.id, input.id), eq(sharedExpense.householdId, ctx.householdId), isNull(sharedExpense.deletedAt)));
    if (!before) throw new NotFoundError("Shared expense not found");
    const now = new Date();
    const [after] = await tx
      .update(sharedExpense)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(sharedExpense.id, input.id), eq(sharedExpense.householdId, ctx.householdId)))
      .returning();
    await record("shared_expense", input.id, "delete", before, after);
    if (before.transactionId) await deleteTransaction(ctx, { id: before.transactionId }).catch(() => undefined);
    return after;
  },
});

export const listSharedExpenses = defineService({
  name: "sharedExpense.list",
  action: "sharedExpense.read",
  write: false,
  input: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(sharedExpense)
      .where(and(eq(sharedExpense.householdId, ctx.householdId), isNull(sharedExpense.deletedAt)))
      .orderBy(desc(sharedExpense.date), desc(sharedExpense.createdAt))
      .limit(input.limit);
  },
});

/** Per contact per currency. balance > 0: contact owes the owner. Never netted across currencies. */
export const listBalances = defineService({
  name: "sharedExpense.balances",
  action: "sharedExpense.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    return balancesOf(await loadFlow(tx, ctx));
  },
});

export const contactLedger = defineService({
  name: "sharedExpense.ledger",
  action: "sharedExpense.read",
  write: false,
  input: z.object({ contactId: z.uuid() }),
  async handler(ctx, input, tx) {
    const [c] = await tx
      .select()
      .from(contact)
      .where(and(eq(contact.id, input.contactId), eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt)));
    if (!c) throw new NotFoundError("Contact not found");
    const flow = await loadFlow(tx, ctx);

    type Entry = {
      kind: "expense" | "settlement";
      id: string;
      date: string;
      description: string;
      currency: string;
      /** > 0: contact owes the owner more. */
      delta: bigint;
      balanceAfter: bigint;
      at: number;
    };
    const entries: Entry[] = [];
    for (const e of flow.expenses) {
      let delta = 0n;
      if (e.payerId === OWNER) delta = e.shares.find((s) => s.id === input.contactId)?.amount ?? 0n;
      else if (e.payerId === input.contactId) delta = -(e.shares.find((s) => s.id === OWNER)?.amount ?? 0n);
      if (delta === 0n) continue;
      entries.push({ kind: "expense", id: e.id, date: e.date, description: e.description, currency: e.currency, delta, balanceAfter: 0n, at: e.createdAt.getTime() });
    }
    for (const s of flow.settlements) {
      if (s.contactId !== input.contactId) continue;
      entries.push({
        kind: "settlement",
        id: s.id,
        date: s.date,
        description: s.note ?? (s.amount > 0n ? "Settled: they paid you" : "Settled: you paid them"),
        currency: s.currency,
        delta: -s.amount,
        balanceAfter: 0n,
        at: s.createdAt.getTime(),
      });
    }
    entries.sort((a, b) => (a.date === b.date ? a.at - b.at : a.date < b.date ? -1 : 1));
    const running = new Map<string, bigint>();
    for (const e of entries) {
      const next = (running.get(e.currency) ?? 0n) + e.delta;
      running.set(e.currency, next);
      e.balanceAfter = next;
    }
    const balances = balancesOf(flow)
      .filter((b) => b.contactId === input.contactId)
      .map((b) => ({ currency: b.currency, balance: b.balance }));
    return {
      contact: c,
      balances,
      entries: entries.map(({ at: _at, ...rest }) => rest).reverse(),
    };
  },
});

export const settleUp = defineService({
  name: "sharedExpense.settleUp",
  action: "settlement.create",
  write: true,
  input: z.object({
    contactId: z.uuid(),
    currency: currencyCode,
    /** Positive magnitude in minor units. */
    amount: positiveMinor,
    /** received: contact paid the owner. paid: owner paid the contact. Default: from the current balance sign. */
    direction: z.enum(["received", "paid"]).optional(),
    /** Optional: records the cash movement as an income/expense transaction in this account. */
    accountId: z.uuid().optional(),
    date: dateStr.optional(),
    note: z.string().trim().max(300).nullable().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    await assertContacts(tx, ctx, [input.contactId]);
    const balance =
      balancesOf(await loadFlow(tx, ctx)).find((b) => b.contactId === input.contactId && b.currency === input.currency)?.balance ?? 0n;
    let direction = input.direction;
    if (!direction) {
      if (balance === 0n) throw new ValidationError("Nothing is owed in this currency");
      direction = balance > 0n ? "received" : "paid";
    }
    const signed = direction === "received" ? input.amount : -input.amount;

    let date = input.date;
    if (!date) {
      const [h] = await tx.select({ tz: household.timezone }).from(household).where(eq(household.id, ctx.householdId));
      date = todayInTz(h?.tz ?? "UTC");
    }

    let transactionId: string | null = null;
    if (input.accountId) {
      const [acct] = await tx
        .select()
        .from(account)
        .where(and(eq(account.id, input.accountId), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
      if (!acct) throw new NotFoundError("Account not found");
      if (acct.currency !== input.currency) throw new ValidationError("Account currency must match the settlement currency");
      const created = await createTransaction(ctx, {
        accountId: input.accountId,
        date,
        amount: signed,
        type: signed > 0n ? "income" : "expense",
        rawPayee: "Settle up",
        notes: input.note ?? "Settle up",
        splits: [{ categoryId: null, amount: signed, note: `settlement:${input.contactId}`, excludeFromBudget: true }],
      });
      transactionId = created.id;
    }

    try {
      const [row] = await tx
        .insert(settlement)
        .values({
          householdId: ctx.householdId,
          contactId: input.contactId,
          date,
          amount: signed,
          currency: input.currency,
          transactionId,
          note: input.note ?? null,
        })
        .returning();
      await record("settlement", row.id, "create", null, row);
      return row;
    } catch (e) {
      if (transactionId) await deleteTransaction(ctx, { id: transactionId }).catch(() => undefined);
      throw e;
    }
  },
});

export const listSettlements = defineService({
  name: "settlement.list",
  action: "settlement.read",
  write: false,
  input: z.object({ contactId: z.uuid().optional() }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(settlement)
      .where(
        and(
          eq(settlement.householdId, ctx.householdId),
          isNull(settlement.deletedAt),
          input.contactId ? eq(settlement.contactId, input.contactId) : undefined,
        ),
      )
      .orderBy(asc(settlement.date));
  },
});
