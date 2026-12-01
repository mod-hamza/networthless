import { vi } from "vitest";

// Agent permission matrix is not under test here.
vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category, payee } from "@/db/schema/categorization";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { DEFAULT_LAYOUT_ITEMS, getLayout, saveLayout } from "@/server/services/dashboard";
import { dailySpending, incomeVsExpenses, recentTransactions, spendingByCategory, topPayees } from "@/server/services/reports";

type TxOpts = {
  accountId: string;
  date: string;
  amount: bigint;
  amountBase?: bigint;
  type?: "expense" | "income" | "transfer";
  status?: "draft" | "pending" | "cleared";
  categoryId?: string;
  payeeId?: string;
  deleted?: boolean;
  demo?: boolean;
  currency?: string;
};

async function mkAccount(ctx: Context, extra: Partial<typeof account.$inferInsert> = {}) {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD", ...extra }).returning();
  return a!;
}
async function mkCat(ctx: Context, name: string, parentId?: string) {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name, parentId }).returning();
  return c!;
}
async function mkPayee(ctx: Context, name: string) {
  const [p] = await db.insert(payee).values({ householdId: ctx.householdId, name }).returning();
  return p!;
}
async function mkTx(ctx: Context, o: TxOpts) {
  const [t] = await db
    .insert(transaction)
    .values({
      householdId: ctx.householdId,
      accountId: o.accountId,
      date: o.date,
      amount: o.amount,
      currency: o.currency ?? "USD",
      amountBase: o.amountBase ?? o.amount,
      type: o.type ?? (o.amount < 0n ? "expense" : "income"),
      status: o.status ?? "cleared",
      payeeId: o.payeeId,
      deletedAt: o.deleted ? new Date() : null,
      isDemo: o.demo ?? false,
    })
    .returning();
  await db.insert(transactionSplit).values({ householdId: ctx.householdId, transactionId: t!.id, categoryId: o.categoryId, amount: o.amount, amountBase: o.amountBase ?? o.amount });
  return t!;
}

const RANGE = { dateFrom: "2025-03-01", dateTo: "2025-04-30" };

describe("reports", () => {
  it("spendingByCategory: base currency, excludes drafts/deleted/transfers/demo, drill-down", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const food = await mkCat(ctx, "Food");
    const groceries = await mkCat(ctx, "Groceries", food.id);
    const dining = await mkCat(ctx, "Dining", food.id);
    const fun = await mkCat(ctx, "Fun");

    await mkTx(ctx, { accountId: a.id, date: "2025-03-05", amount: -1000n, categoryId: groceries.id });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-06", amount: -500n, categoryId: dining.id });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-07", amount: -300n, categoryId: food.id });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-08", amount: -2000n, categoryId: fun.id });
    // foreign currency: 100.00 EUR stored as 11000 base cents -> converted via amount_base
    await mkTx(ctx, { accountId: a.id, date: "2025-03-09", amount: -10000n, amountBase: -11000n, currency: "EUR", categoryId: fun.id });
    // excluded
    await mkTx(ctx, { accountId: a.id, date: "2025-03-10", amount: -9999n, categoryId: fun.id, status: "draft" });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-10", amount: -9999n, categoryId: fun.id, deleted: true });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-10", amount: -9999n, categoryId: fun.id, type: "transfer" });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-10", amount: -9999n, categoryId: fun.id, demo: true });
    await mkTx(ctx, { accountId: a.id, date: "2025-05-10", amount: -9999n, categoryId: fun.id }); // outside range
    await mkTx(ctx, { accountId: a.id, date: "2025-03-11", amount: 5000n, categoryId: fun.id }); // income

    const top = await spendingByCategory(ctx, RANGE);
    expect(top.baseCurrency).toBe("USD");
    expect(top.items.map((i) => [i.name, i.amountMinor])).toEqual([
      ["Fun", "13000"],
      ["Food", "1800"],
    ]);
    expect(top.total).toBe("14800");
    expect(top.items.find((i) => i.name === "Food")!.hasChildren).toBe(true);
    expect(top.items.find((i) => i.name === "Fun")!.hasChildren).toBe(false);

    const kids = await spendingByCategory(ctx, { ...RANGE, parentId: food.id });
    expect(kids.items.map((i) => [i.name, i.amountMinor])).toEqual([
      ["Groceries", "1000"],
      ["Dining", "500"],
      ["Food", "300"],
    ]);

    const withTransfers = await spendingByCategory(ctx, { ...RANGE, includeTransfers: true });
    expect(withTransfers.total).toBe("24799");

    const none = await spendingByCategory(ctx, { ...RANGE, accountIds: [] });
    expect(none.items).toEqual([]);
  });

  it("spendingByCategory: account filter and split proration", async () => {
    const { ctx } = await makeUser();
    const a1 = await mkAccount(ctx, { name: "A1" });
    const a2 = await mkAccount(ctx, { name: "A2" });
    const c = await mkCat(ctx, "Misc");
    await mkTx(ctx, { accountId: a1.id, date: "2025-03-05", amount: -100n, categoryId: c.id });
    await mkTx(ctx, { accountId: a2.id, date: "2025-03-05", amount: -250n, categoryId: c.id });
    const r1 = await spendingByCategory(ctx, { ...RANGE, accountIds: [a1.id] });
    expect(r1.total).toBe("100");
    const r2 = await spendingByCategory(ctx, RANGE);
    expect(r2.total).toBe("350");
    // uncategorized shows as null id
    await mkTx(ctx, { accountId: a1.id, date: "2025-03-06", amount: -40n });
    const r3 = await spendingByCategory(ctx, { ...RANGE, accountIds: [a1.id] });
    expect(r3.items.find((i) => i.categoryId === null)?.amountMinor).toBe("40");
  });

  it("agent actor does not see agent_visible=false accounts", async () => {
    const { ctx } = await makeUser();
    const shown = await mkAccount(ctx, { name: "Shown" });
    const hidden = await mkAccount(ctx, { name: "Hidden", agentVisible: false });
    await mkTx(ctx, { accountId: shown.id, date: "2025-03-05", amount: -100n });
    await mkTx(ctx, { accountId: hidden.id, date: "2025-03-05", amount: -700n });
    expect((await spendingByCategory(ctx, RANGE)).total).toBe("800");
    expect((await spendingByCategory({ ...ctx, actor: "agent" }, RANGE)).total).toBe("100");
    expect((await recentTransactions({ ...ctx, actor: "agent" }, { limit: 10 })).length).toBe(1);
  });

  it("demo rows count only in a household with no real transactions", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    await mkTx(ctx, { accountId: a.id, date: "2025-03-05", amount: -100n, demo: true });
    expect((await spendingByCategory(ctx, RANGE)).total).toBe("100");
    await mkTx(ctx, { accountId: a.id, date: "2025-03-06", amount: -50n });
    expect((await spendingByCategory(ctx, RANGE)).total).toBe("50");
  });

  it("incomeVsExpenses: monthly buckets with gap fill and net; weekly", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    await mkTx(ctx, { accountId: a.id, date: "2025-03-05", amount: 100000n });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-20", amount: -30000n });
    await mkTx(ctx, { accountId: a.id, date: "2025-05-02", amount: -1000n });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-21", amount: -77777n, type: "transfer" });

    const m = await incomeVsExpenses(ctx, { dateFrom: "2025-03-01", dateTo: "2025-05-31", granularity: "month" });
    expect(m.points.map((p) => [p.bucket, p.incomeMinor, p.expenseMinor, p.netMinor])).toEqual([
      ["2025-03-01", "100000", "30000", "70000"],
      ["2025-04-01", "0", "0", "0"],
      ["2025-05-01", "0", "1000", "-1000"],
    ]);

    const w = await incomeVsExpenses(ctx, { dateFrom: "2025-03-03", dateTo: "2025-03-23", granularity: "week" });
    expect(w.points.map((p) => p.bucket)).toEqual(["2025-03-03", "2025-03-10", "2025-03-17"]);
    expect(w.points[0]!.incomeMinor).toBe("100000");
    expect(w.points[2]!.expenseMinor).toBe("30000");
  });

  it("topPayees by amount and count; dailySpending", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const big = await mkPayee(ctx, "Big Shop");
    const small = await mkPayee(ctx, "Small Cafe");
    await mkTx(ctx, { accountId: a.id, date: "2025-03-05", amount: -5000n, payeeId: big.id });
    for (const d of ["2025-03-06", "2025-03-06", "2025-03-07"]) await mkTx(ctx, { accountId: a.id, date: d, amount: -100n, payeeId: small.id });

    const byAmount = await topPayees(ctx, { ...RANGE });
    expect(byAmount.items.map((i) => [i.name, i.totalMinor, i.count])).toEqual([
      ["Big Shop", "5000", 1],
      ["Small Cafe", "300", 3],
    ]);
    const byCount = await topPayees(ctx, { ...RANGE, by: "count", limit: 1 });
    expect(byCount.items.map((i) => i.name)).toEqual(["Small Cafe"]);

    const days = await dailySpending(ctx, RANGE);
    expect(days.days).toEqual([
      { date: "2025-03-05", amountMinor: "5000" },
      { date: "2025-03-06", amountMinor: "200" },
      { date: "2025-03-07", amountMinor: "100" },
    ]);
  });

  it("recentTransactions: newest first, limit, excludes drafts", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const c = await mkCat(ctx, "Rent");
    await mkTx(ctx, { accountId: a.id, date: "2025-03-01", amount: -100n, categoryId: c.id });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-03", amount: -300n });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-02", amount: -200n });
    await mkTx(ctx, { accountId: a.id, date: "2025-03-09", amount: -900n, status: "draft" });
    const r = await recentTransactions(ctx, { limit: 2 });
    expect(r.map((t) => t.amountMinor)).toEqual(["-300", "-200"]);
    expect(r[0]!.decimals).toBe(2);
    const all = await recentTransactions(ctx, { limit: 10 });
    expect(all.at(-1)!.categoryName).toBe("Rent");
  });

  it("tenant isolation: another household sees none of it", async () => {
    const { ctx: A } = await makeUser();
    const { ctx: B } = await makeUser();
    const a = await mkAccount(A);
    const c = await mkCat(A, "Secret");
    const p = await mkPayee(A, "Hidden Payee");
    await mkTx(A, { accountId: a.id, date: "2025-03-05", amount: -1234n, categoryId: c.id, payeeId: p.id });

    expect((await spendingByCategory(B, RANGE)).items).toEqual([]);
    expect((await spendingByCategory(B, { ...RANGE, parentId: c.id })).items).toEqual([]);
    expect((await spendingByCategory(B, { ...RANGE, accountIds: [a.id] })).items).toEqual([]);
    expect((await topPayees(B, RANGE)).items).toEqual([]);
    expect((await dailySpending(B, RANGE)).days).toEqual([]);
    expect(await recentTransactions(B, { limit: 10 })).toEqual([]);
    const inc = await incomeVsExpenses(B, { ...RANGE, granularity: "month" });
    expect(inc.points.every((x) => x.incomeMinor === "0" && x.expenseMinor === "0")).toBe(true);
    expect((await spendingByCategory(A, RANGE)).total).toBe("1234");
  });
});

describe("dashboard layout", () => {
  it("returns the default, saves named layouts per user, isolates users", async () => {
    const { ctx } = await makeUser();
    const { ctx: other } = await makeUser();

    const d = await getLayout(ctx, {});
    expect(d.isDefault).toBe(true);
    expect(d.items).toHaveLength(DEFAULT_LAYOUT_ITEMS.length);

    const first = await saveLayout(ctx, { layoutId: d.activeId, items: [{ i: "nw", type: "net-worth", x: 0, y: 0, w: 4, h: 3 }] });
    const second = await saveLayout(ctx, { name: "Spending focus", items: [{ i: "s", type: "spending-donut", x: 0, y: 0, w: 6, h: 6 }] });
    expect(second.layouts.map((l) => l.name)).toEqual(["Default", "Spending focus"]);

    const active = await getLayout(ctx, {});
    expect(active.name).toBe("Spending focus");
    expect(active.isDefault).toBe(false);
    const orig = await getLayout(ctx, { layoutId: first.layoutId });
    expect(orig.items.map((i) => i.type)).toEqual(["net-worth"]);

    expect((await getLayout(other, {})).isDefault).toBe(true);
    await expect(getLayout(other, { layoutId: second.layoutId })).rejects.toThrow();
  });
});
