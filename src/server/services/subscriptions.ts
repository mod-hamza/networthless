import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { payee } from "@/db/schema/categorization";
import {
  FREQUENCIES,
  SUBSCRIPTION_STATUSES,
  subscription,
  subscriptionPrice,
  type Frequency,
} from "@/db/schema/recurring";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import { addDays, addMonths, addYears, diffDays } from "@/lib/engine/cal";
import { todayInTz } from "@/lib/dates";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { assertCategory, assertPayee, dateStr, householdTz, loadAccount, minorIn } from "./recurring";

/* ------------------------------------------------------------------ */
/* cost normalization                                                  */
/* ------------------------------------------------------------------ */

/** Charges per year as a fraction num/den. */
function cyclesPerYear(freq: Frequency, interval: number): { num: bigint; den: bigint } {
  const n = BigInt(interval);
  switch (freq) {
    case "daily":
      return { num: 365n, den: n };
    case "weekly":
      return { num: 365n, den: 7n * n };
    case "monthly":
      return { num: 12n, den: n };
    case "yearly":
      return { num: 1n, den: n };
  }
}

function divRound(n: bigint, d: bigint): bigint {
  return (2n * n + d) / (2n * d);
}

/** Cost per month and per year for a positive per-cycle amount (minor units, half-up). */
export function normalizedCost(amount: bigint, freq: Frequency, interval: number) {
  const { num, den } = cyclesPerYear(freq, interval);
  return { monthly: divRound(amount * num, den * 12n), yearly: divRound(amount * num, den) };
}

function stepDate(date: string, freq: Frequency, interval: number): string {
  switch (freq) {
    case "daily":
      return addDays(date, interval);
    case "weekly":
      return addDays(date, 7 * interval);
    case "monthly":
      return addMonths(date, interval);
    case "yearly":
      return addYears(date, interval);
  }
}

/** First charge on or after `today`, rolling the stored date forward by the billing cycle. */
export function nextChargeDate(
  sub: { nextChargeDate: string | null; frequency: Frequency; intervalCount: number },
  today: string,
): string | null {
  if (!sub.nextChargeDate) return null;
  let d = sub.nextChargeDate;
  for (let i = 0; i < 5000 && d < today; i++) d = stepDate(d, sub.frequency, sub.intervalCount);
  return d;
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

type SubRow = typeof subscription.$inferSelect;

const subFields = {
  name: z.string().trim().min(1).max(120),
  /** Positive per-cycle amount. */
  amount: minorIn,
  accountId: z.uuid().nullish(),
  categoryId: z.uuid().nullish(),
  payeeId: z.uuid().nullish(),
  frequency: z.enum(FREQUENCIES).default("monthly"),
  intervalCount: z.number().int().min(1).max(1000).default(1),
  nextChargeDate: dateStr.nullish(),
  startedOn: dateStr.nullish(),
  notes: z.string().trim().max(2000).nullish(),
};

function positive(n: bigint): bigint {
  const abs = n < 0n ? -n : n;
  if (abs === 0n) throw new ValidationError("Amount must not be zero");
  return abs;
}

async function loadSub(tx: Tx, ctx: Context, id: string): Promise<SubRow> {
  const [row] = await tx
    .select()
    .from(subscription)
    .where(and(eq(subscription.id, id), eq(subscription.householdId, ctx.householdId), isNull(subscription.deletedAt)));
  if (!row) throw new NotFoundError("Subscription not found");
  return row;
}

async function insertSubscription(
  tx: Tx,
  ctx: Context,
  record: Helpers["record"],
  input: {
    name: string;
    amount: bigint;
    currency: string;
    accountId?: string | null;
    categoryId?: string | null;
    payeeId?: string | null;
    frequency: Frequency;
    intervalCount: number;
    nextChargeDate?: string | null;
    startedOn?: string | null;
    notes?: string | null;
    detected?: boolean;
  },
  today: string,
) {
  const [row] = await tx
    .insert(subscription)
    .values({
      householdId: ctx.householdId,
      name: input.name,
      amount: input.amount,
      currency: input.currency,
      accountId: input.accountId ?? null,
      categoryId: input.categoryId ?? null,
      payeeId: input.payeeId ?? null,
      frequency: input.frequency,
      intervalCount: input.intervalCount,
      nextChargeDate: input.nextChargeDate ?? null,
      startedOn: input.startedOn ?? null,
      notes: input.notes ?? null,
      detected: input.detected ?? false,
    })
    .returning();
  await record("subscription", row.id, "create", null, row);
  return { row, effective: input.startedOn ?? today };
}

export const createSubscription = defineService({
  name: "subscription.create",
  action: "subscription.create",
  write: true,
  input: z.object({ ...subFields, currency: z.string().length(3).optional() }),
  async handler(ctx, input, tx, helpers) {
    let currency = input.currency;
    if (input.accountId) currency = (await loadAccount(tx, ctx, input.accountId)).currency;
    if (!currency) throw new ValidationError("Pass an account or a currency");
    await assertCategory(tx, ctx, input.categoryId);
    await assertPayee(tx, ctx, input.payeeId);
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const amount = positive(input.amount);
    const { row, effective } = await insertSubscription(
      tx,
      ctx,
      helpers.record,
      { ...input, amount, currency },
      today,
    );
    await tx.insert(subscriptionPrice).values({
      householdId: ctx.householdId,
      subscriptionId: row.id,
      effectiveDate: effective,
      amount,
      currency,
    });
    return row;
  },
});

export const updateSubscription = defineService({
  name: "subscription.update",
  action: "subscription.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: subFields.name.optional(),
    amount: minorIn.optional(),
    categoryId: z.uuid().nullish(),
    payeeId: z.uuid().nullish(),
    accountId: z.uuid().nullish(),
    frequency: z.enum(FREQUENCIES).optional(),
    intervalCount: subFields.intervalCount.optional(),
    nextChargeDate: dateStr.nullish(),
    status: z.enum(SUBSCRIPTION_STATUSES).optional(),
    notes: subFields.notes,
    /** Date a new price takes effect (default today). */
    priceEffectiveDate: dateStr.optional(),
  }),
  async handler(ctx, input, tx, helpers) {
    const before = await loadSub(tx, ctx, input.id);
    await assertCategory(tx, ctx, input.categoryId);
    await assertPayee(tx, ctx, input.payeeId);
    if (input.accountId) await loadAccount(tx, ctx, input.accountId);
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const patch: Partial<typeof subscription.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
    if (input.payeeId !== undefined) patch.payeeId = input.payeeId;
    if (input.accountId !== undefined) patch.accountId = input.accountId;
    if (input.frequency !== undefined) patch.frequency = input.frequency;
    if (input.intervalCount !== undefined) patch.intervalCount = input.intervalCount;
    if (input.nextChargeDate !== undefined) patch.nextChargeDate = input.nextChargeDate;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.status !== undefined) {
      patch.status = input.status;
      patch.cancelledOn = input.status === "cancelled" ? today : null;
    }
    const newAmount = input.amount !== undefined ? positive(input.amount) : undefined;
    if (newAmount !== undefined) patch.amount = newAmount;
    const [after] = await tx
      .update(subscription)
      .set(patch)
      .where(and(eq(subscription.id, before.id), eq(subscription.householdId, ctx.householdId)))
      .returning();
    if (newAmount !== undefined && newAmount !== before.amount) {
      await tx.insert(subscriptionPrice).values({
        householdId: ctx.householdId,
        subscriptionId: before.id,
        effectiveDate: input.priceEffectiveDate ?? today,
        amount: newAmount,
        currency: before.currency,
      });
    }
    await helpers.record("subscription", before.id, "update", before, after);
    return after;
  },
});

export const deleteSubscription = defineService({
  name: "subscription.delete",
  action: "subscription.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, helpers) {
    const before = await loadSub(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(subscription)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(subscription.id, before.id), eq(subscription.householdId, ctx.householdId)))
      .returning();
    await helpers.record("subscription", before.id, "delete", before, after);
    return { id: before.id };
  },
});

export const listSubscriptions = defineService({
  name: "subscription.list",
  action: "subscription.read",
  write: false,
  input: z.object({ status: z.enum(SUBSCRIPTION_STATUSES).optional() }).default({}),
  async handler(ctx, input, tx) {
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const conds = [eq(subscription.householdId, ctx.householdId), isNull(subscription.deletedAt)];
    if (input.status) conds.push(eq(subscription.status, input.status));
    const rows = await tx
      .select()
      .from(subscription)
      .where(and(...conds))
      .orderBy(asc(subscription.name));
    const items = rows.map((r) => ({
      ...r,
      ...normalizedCost(r.amount, r.frequency, r.intervalCount),
      nextChargeDate: r.status === "active" ? nextChargeDate(r, today) : r.nextChargeDate,
    }));
    // Burn per currency: active subscriptions only. No cross-currency conversion here.
    const totals: Record<string, { monthly: bigint; yearly: bigint }> = {};
    for (const i of items) {
      if (i.status !== "active") continue;
      const t = (totals[i.currency] ??= { monthly: 0n, yearly: 0n });
      t.monthly += i.monthly;
      t.yearly += i.yearly;
    }
    return { items, totals };
  },
});

export const getSubscriptionPrices = defineService({
  name: "subscription.prices",
  action: "subscription.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const sub = await loadSub(tx, ctx, input.id);
    return tx
      .select()
      .from(subscriptionPrice)
      .where(and(eq(subscriptionPrice.subscriptionId, sub.id), eq(subscriptionPrice.householdId, ctx.householdId)))
      .orderBy(asc(subscriptionPrice.effectiveDate));
  },
});

/* ------------------------------------------------------------------ */
/* detection                                                           */
/* ------------------------------------------------------------------ */

export type SubscriptionSuggestion = {
  payeeId: string;
  payeeName: string;
  amount: bigint;
  currency: string;
  frequency: "weekly" | "monthly" | "yearly";
  intervalCount: 1;
  accountId: string;
  categoryId: string | null;
  lastChargeDate: string;
  nextChargeDate: string;
  charges: number;
  transactionIds: string[];
  /** Per-charge amounts in date order, for price history. */
  history: { date: string; amount: bigint; transactionId: string }[];
};

const NOMINAL: Record<SubscriptionSuggestion["frequency"], number> = { weekly: 7, monthly: 30, yearly: 365 };
const TOLERANCE_DAYS = 3;
const AMOUNT_TOLERANCE_PCT = 10n;

function classify(
  gaps: number[],
  allowed: readonly SubscriptionSuggestion["frequency"][] = ["weekly", "monthly"],
): SubscriptionSuggestion["frequency"] | null {
  for (const f of allowed) {
    if (gaps.every((g) => Math.abs(g - NOMINAL[f]) <= TOLERANCE_DAYS)) return f;
  }
  return null;
}

type Charge = { id: string; date: string; abs: bigint; accountId: string; currency: string };

/** Greedy amount clusters: each member within +-10% of the cluster median. */
function amountClusters(charges: Charge[]): Charge[][] {
  const sorted = [...charges].sort((a, b) => (a.abs < b.abs ? -1 : a.abs > b.abs ? 1 : 0));
  const out: Charge[][] = [];
  for (const c of sorted) {
    const cur = out[out.length - 1];
    if (cur) {
      const median = cur[Math.floor(cur.length / 2)].abs;
      const diff = c.abs > median ? c.abs - median : median - c.abs;
      if (diff * 100n <= median * AMOUNT_TOLERANCE_PCT) {
        cur.push(c);
        continue;
      }
    }
    out.push([c]);
  }
  return out;
}

async function detectIn(tx: Tx, ctx: Context): Promise<SubscriptionSuggestion[]> {
  const today = todayInTz(await householdTz(tx, ctx.householdId));
  const since = addMonths(today, -12);
  // Yearly charges need a wider window: 25 months fits 3 annual charges.
  const sinceYearly = addMonths(today, -25);
  const rows = await tx
    .select({
      id: transaction.id,
      date: transaction.date,
      amount: transaction.amount,
      currency: transaction.currency,
      accountId: transaction.accountId,
      payeeId: transaction.payeeId,
      payeeName: payee.name,
    })
    .from(transaction)
    .innerJoin(payee, eq(payee.id, transaction.payeeId))
    .where(
      and(
        eq(transaction.householdId, ctx.householdId),
        eq(payee.householdId, ctx.householdId),
        isNull(transaction.deletedAt),
        eq(transaction.type, "expense"),
        ne(transaction.status, "draft"),
        isNotNull(transaction.payeeId),
        gte(transaction.date, sinceYearly),
        lt(transaction.amount, 0n),
      ),
    )
    .orderBy(asc(transaction.date));

  const existing = await tx
    .select({ payeeId: subscription.payeeId })
    .from(subscription)
    .where(
      and(
        eq(subscription.householdId, ctx.householdId),
        isNull(subscription.deletedAt),
        isNotNull(subscription.payeeId),
      ),
    );
  const taken = new Set(existing.map((e) => e.payeeId));

  const groups = new Map<string, { name: string; currency: string; charges: Charge[] }>();
  const yearlyGroups = new Map<string, { name: string; currency: string; charges: Charge[] }>();
  for (const r of rows) {
    if (!r.payeeId || taken.has(r.payeeId)) continue;
    const key = `${r.payeeId}|${r.currency}`;
    const charge = { id: r.id, date: r.date, abs: -r.amount, accountId: r.accountId, currency: r.currency };
    const y = yearlyGroups.get(key) ?? { name: r.payeeName, currency: r.currency, charges: [] };
    y.charges.push(charge);
    yearlyGroups.set(key, y);
    if (r.date < since) continue;
    const g = groups.get(key) ?? { name: r.payeeName, currency: r.currency, charges: [] };
    g.charges.push(charge);
    groups.set(key, g);
  }

  const found: SubscriptionSuggestion[] = [];
  // Weekly/monthly: 3+ charges in 12 months. Yearly: 2+ charges ~1 year apart within 25 months.
  const passes = [
    { source: groups, min: 3, allowed: ["weekly", "monthly"] as const },
    { source: yearlyGroups, min: 2, allowed: ["yearly"] as const },
  ];
  for (const { source, min, allowed } of passes)
  for (const [key, g] of source) {
    const payeeId = key.split("|")[0];
    for (const cluster of amountClusters(g.charges)) {
      if (cluster.length < min) continue;
      const byDate = [...cluster].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
      const gaps = byDate.slice(1).map((c, i) => diffDays(c.date, byDate[i].date));
      const frequency = classify(gaps, allowed);
      if (!frequency) continue;
      const last = byDate[byDate.length - 1];
      found.push({
        payeeId,
        payeeName: g.name,
        amount: last.abs,
        currency: g.currency,
        frequency,
        intervalCount: 1,
        accountId: last.accountId,
        categoryId: null,
        lastChargeDate: last.date,
        nextChargeDate: stepDate(last.date, frequency === "weekly" ? "weekly" : frequency === "monthly" ? "monthly" : "yearly", 1),
        charges: byDate.length,
        transactionIds: byDate.map((c) => c.id),
        history: byDate.map((c) => ({ date: c.date, amount: c.abs, transactionId: c.id })),
      });
    }
  }
  // Category of the latest charge (first split).
  for (const s of found) {
    const [sp] = await tx
      .select({ categoryId: transactionSplit.categoryId })
      .from(transactionSplit)
      .where(
        and(
          eq(transactionSplit.householdId, ctx.householdId),
          eq(transactionSplit.transactionId, s.transactionIds[s.transactionIds.length - 1]),
        ),
      )
      .limit(1);
    s.categoryId = sp?.categoryId ?? null;
  }
  return found.sort((a, b) => (a.payeeName < b.payeeName ? -1 : 1));
}

/**
 * Suggestions for payees that repeat at a regular interval with similar amount: weekly/monthly
 * 3+ times in 12 months, yearly 2+ times within 25 months.
 */
export const detectSubscriptions = defineService({
  name: "subscription.detect",
  action: "subscription.read",
  write: false,
  input: z.object({}).default({}),
  handler: (ctx, _input, tx) => detectIn(tx, ctx),
});

export const convertSuggestion = defineService({
  name: "subscription.convert",
  action: "subscription.create",
  write: true,
  input: z.object({ payeeId: z.uuid(), name: subFields.name.optional() }),
  async handler(ctx, input, tx, helpers) {
    const sug = (await detectIn(tx, ctx)).find((s) => s.payeeId === input.payeeId);
    if (!sug) throw new NotFoundError("No subscription suggestion for that payee");
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const { row } = await insertSubscription(
      tx,
      ctx,
      helpers.record,
      {
        name: input.name ?? sug.payeeName,
        amount: sug.amount,
        currency: sug.currency,
        accountId: sug.accountId,
        categoryId: sug.categoryId,
        payeeId: sug.payeeId,
        frequency: sug.frequency,
        intervalCount: 1,
        nextChargeDate: sug.nextChargeDate,
        startedOn: sug.history[0].date,
        detected: true,
      },
      today,
    );
    // Price history: first charge plus every change.
    let prev: bigint | null = null;
    for (const h of sug.history) {
      if (prev !== null && h.amount === prev) continue;
      await tx.insert(subscriptionPrice).values({
        householdId: ctx.householdId,
        subscriptionId: row.id,
        effectiveDate: h.date,
        amount: h.amount,
        currency: sug.currency,
        transactionId: h.transactionId,
      });
      prev = h.amount;
    }
    return row;
  },
});

export type PriceChangeEvent = {
  type: "subscription.price_change";
  subscriptionId: string;
  name: string;
  from: bigint;
  to: bigint;
  currency: string;
  date: string;
  transactionId: string;
};

/**
 * Call for a new charge. When it belongs to an active subscription (same payee and currency) and
 * its amount differs from the current price, records the new price and returns an event; else null.
 * Also advances the next charge date. Idempotent per transaction.
 */
export const detectPriceChange = defineService({
  name: "subscription.priceChange",
  action: "subscription.update",
  write: true,
  input: z.object({ transactionId: z.uuid() }),
  async handler(ctx, input, tx, helpers): Promise<PriceChangeEvent | null> {
    const [t] = await tx
      .select()
      .from(transaction)
      .where(
        and(
          eq(transaction.id, input.transactionId),
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
        ),
      );
    if (!t) throw new NotFoundError("Transaction not found");
    if (t.type !== "expense" || t.amount >= 0n || !t.payeeId || t.status === "draft") return null;

    const [sub] = await tx
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.householdId, ctx.householdId),
          eq(subscription.payeeId, t.payeeId),
          eq(subscription.currency, t.currency),
          eq(subscription.status, "active"),
          isNull(subscription.deletedAt),
        ),
      )
      .limit(1);
    if (!sub) return null;

    const [seen] = await tx
      .select({ id: subscriptionPrice.id })
      .from(subscriptionPrice)
      .where(
        and(
          eq(subscriptionPrice.householdId, ctx.householdId),
          eq(subscriptionPrice.subscriptionId, sub.id),
          eq(subscriptionPrice.transactionId, t.id),
        ),
      );
    if (seen) return null;
    const [latest] = await tx
      .select()
      .from(subscriptionPrice)
      .where(and(eq(subscriptionPrice.subscriptionId, sub.id), eq(subscriptionPrice.householdId, ctx.householdId)))
      .orderBy(desc(subscriptionPrice.effectiveDate), desc(subscriptionPrice.createdAt))
      .limit(1);
    if (latest && t.date < latest.effectiveDate) return null;

    const charged = -t.amount;
    const patch: Partial<typeof subscription.$inferInsert> = {
      updatedAt: new Date(),
      nextChargeDate: stepDate(t.date, sub.frequency, sub.intervalCount),
    };
    let event: PriceChangeEvent | null = null;
    if (charged !== sub.amount) {
      patch.amount = charged;
      await tx.insert(subscriptionPrice).values({
        householdId: ctx.householdId,
        subscriptionId: sub.id,
        effectiveDate: t.date,
        amount: charged,
        currency: sub.currency,
        transactionId: t.id,
      });
      event = {
        type: "subscription.price_change",
        subscriptionId: sub.id,
        name: sub.name,
        from: sub.amount,
        to: charged,
        currency: sub.currency,
        date: t.date,
        transactionId: t.id,
      };
    }
    const [after] = await tx
      .update(subscription)
      .set(patch)
      .where(and(eq(subscription.id, sub.id), eq(subscription.householdId, ctx.householdId)))
      .returning();
    await helpers.record("subscription", sub.id, "update", sub, after);
    return event;
  },
});

/** Ids of recent expense transactions (for the weekly job to feed into detectPriceChange). */
export const recentExpenseIds = defineService({
  name: "subscription.recentCharges",
  action: "subscription.read",
  write: false,
  input: z.object({ days: z.number().int().min(1).max(366).default(35) }).default({ days: 35 }),
  async handler(ctx, input, tx) {
    const today = todayInTz(await householdTz(tx, ctx.householdId));
    const subs = await tx
      .select({ payeeId: subscription.payeeId })
      .from(subscription)
      .where(
        and(
          eq(subscription.householdId, ctx.householdId),
          eq(subscription.status, "active"),
          isNull(subscription.deletedAt),
          isNotNull(subscription.payeeId),
        ),
      );
    const payeeIds = subs.map((s) => s.payeeId!);
    if (payeeIds.length === 0) return [] as string[];
    const rows = await tx
      .select({ id: transaction.id })
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          eq(transaction.type, "expense"),
          inArray(transaction.payeeId, payeeIds),
          gte(transaction.date, addDays(today, -input.days)),
        ),
      )
      .orderBy(asc(transaction.date));
    return rows.map((r) => r.id);
  },
});
