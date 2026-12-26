import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { payee } from "@/db/schema/categorization";
import { addMonths } from "@/lib/engine/cal";
import { todayInTz } from "@/lib/dates";
import { NotFoundError } from "@/server/errors";
import type { Context } from "@/server/context";
import {
  convertSuggestion,
  createSubscription,
  deleteSubscription,
  detectPriceChange,
  detectSubscriptions,
  getSubscriptionPrices,
  listSubscriptions,
  normalizedCost,
  updateSubscription,
} from "@/server/services/subscriptions";
import { createTransaction } from "@/server/services/transactions";

const today = todayInTz("UTC");

async function mkAccount(ctx: Context) {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Card", type: "bank", currency: "USD" }).returning();
  return a;
}
async function mkPayee(ctx: Context, name: string) {
  const [p] = await db.insert(payee).values({ householdId: ctx.householdId, name }).returning();
  return p;
}
async function charge(ctx: Context, accountId: string, payeeId: string, date: string, amount: number) {
  return createTransaction(ctx, { accountId, payeeId, date, amount: -amount });
}

describe("subscriptions", () => {
  it("normalizes cost to monthly and yearly", () => {
    expect(normalizedCost(1000n, "yearly", 1)).toEqual({ monthly: 83n, yearly: 1000n });
    expect(normalizedCost(1000n, "monthly", 1)).toEqual({ monthly: 1000n, yearly: 12000n });
    expect(normalizedCost(1000n, "monthly", 3)).toEqual({ monthly: 333n, yearly: 4000n });
    expect(normalizedCost(700n, "weekly", 1).yearly).toBe(36500n);
  });

  it("CRUD with price history, totals and soft delete", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const s = await createSubscription(ctx, { name: "Spotify", amount: 1099, accountId: a.id, nextChargeDate: today });
    await createSubscription(ctx, { name: "Cloud", amount: 12000, accountId: a.id, frequency: "yearly" });
    await updateSubscription(ctx, { id: s.id, amount: 1199 });
    const prices = await getSubscriptionPrices(ctx, { id: s.id });
    expect(prices.map((p) => p.amount)).toEqual([1099n, 1199n]);

    const listed = await listSubscriptions(ctx, {});
    const items = listed.items;
    let totals = listed.totals;
    expect(items).toHaveLength(2);
    expect(totals.USD).toEqual({ monthly: 1199n + 1000n, yearly: 1199n * 12n + 12000n });
    expect(items.find((i) => i.name === "Spotify")?.nextChargeDate).toBe(today);

    await updateSubscription(ctx, { id: s.id, status: "paused" });
    ({ totals } = await listSubscriptions(ctx, {}));
    expect(totals.USD.monthly).toBe(1000n);
    const cancelled = await updateSubscription(ctx, { id: s.id, status: "cancelled" });
    expect(cancelled.cancelledOn).toBe(today);

    await deleteSubscription(ctx, { id: s.id });
    expect((await listSubscriptions(ctx, {})).items).toHaveLength(1);
  });

  it("detects yearly charges within 25 months, not a single annual charge", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const domain = await mkPayee(ctx, "Domain Registrar");
    const once = await mkPayee(ctx, "One-off");
    for (const n of [24, 12]) await charge(ctx, a.id, domain.id, addMonths(today, -n), 1500);
    await charge(ctx, a.id, once.id, addMonths(today, -12), 1500);
    const found = await detectSubscriptions(ctx, {});
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ payeeName: "Domain Registrar", frequency: "yearly", charges: 2, amount: 1500n });
    expect(found[0].nextChargeDate).toBe(addMonths(found[0].lastChargeDate, 12));
  });

  it("detects a monthly Netflix, ignores irregular payees, converts, and flags price change", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const netflix = await mkPayee(ctx, "Netflix");
    const store = await mkPayee(ctx, "Corner Store");
    const gym = await mkPayee(ctx, "Gym");
    for (const n of [4, 3, 2, 1]) await charge(ctx, a.id, netflix.id, addMonths(today, -n), 1599);
    // Irregular timing and amounts.
    for (const [d, amt] of [[-200, 500], [-150, 2300], [-20, 900], [-3, 4100]] as const) {
      const date = new Date(`${today}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + d);
      await charge(ctx, a.id, store.id, date.toISOString().slice(0, 10), amt);
    }
    // Monthly but only two charges.
    for (const n of [2, 1]) await charge(ctx, a.id, gym.id, addMonths(today, -n), 3000);

    const found = await detectSubscriptions(ctx, {});
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ payeeName: "Netflix", amount: 1599n, frequency: "monthly", charges: 4, currency: "USD" });
    expect(found[0].nextChargeDate).toBe(addMonths(found[0].lastChargeDate, 1));

    const sub = await convertSuggestion(ctx, { payeeId: netflix.id });
    expect(sub).toMatchObject({ name: "Netflix", detected: true, status: "active", amount: 1599n });
    expect(await detectSubscriptions(ctx, {})).toEqual([]);
    expect((await getSubscriptionPrices(ctx, { id: sub.id })).map((p) => p.amount)).toEqual([1599n]);

    // Same price: no event. Higher price: event, then idempotent.
    const same = await charge(ctx, a.id, netflix.id, today, 1599);
    expect(await detectPriceChange(ctx, { transactionId: same.id })).toBeNull();
    const up = await charge(ctx, a.id, netflix.id, addMonths(today, 1), 1799);
    const ev = await detectPriceChange(ctx, { transactionId: up.id });
    expect(ev).toMatchObject({ type: "subscription.price_change", from: 1599n, to: 1799n, subscriptionId: sub.id });
    expect(await detectPriceChange(ctx, { transactionId: up.id })).toBeNull();
    const { items } = await listSubscriptions(ctx, {});
    expect(items[0].amount).toBe(1799n);
    expect((await getSubscriptionPrices(ctx, { id: sub.id })).map((p) => p.amount)).toEqual([1599n, 1799n]);
  });

  it("tenant isolation", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const a = await mkAccount(A.ctx);
    const netflix = await mkPayee(A.ctx, "Netflix");
    for (const n of [3, 2, 1]) await charge(A.ctx, a.id, netflix.id, addMonths(today, -n), 1599);
    const s = await createSubscription(A.ctx, { name: "Mine", amount: 100, accountId: a.id });

    expect(await detectSubscriptions(B.ctx, {})).toEqual([]);
    expect((await listSubscriptions(B.ctx, {})).items).toEqual([]);
    await expect(convertSuggestion(B.ctx, { payeeId: netflix.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateSubscription(B.ctx, { id: s.id, name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteSubscription(B.ctx, { id: s.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getSubscriptionPrices(B.ctx, { id: s.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createSubscription(B.ctx, { name: "Steal", amount: 1, accountId: a.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await detectSubscriptions(A.ctx, {})).map((x) => x.payeeName)).toEqual(["Netflix"]);
  });
});
