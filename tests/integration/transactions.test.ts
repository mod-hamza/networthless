import { vi } from "vitest";

// Agent permission matrix is not under test here; let the agent actor reach the services.
vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category, tag } from "@/db/schema/categorization";
import { fxRate } from "@/db/schema/money";
import { NotFoundError, ValidationError } from "@/server/errors";
import { resolveRate } from "@/server/fx-lookup";
import type { Context } from "@/server/context";
import { createBudget, getBudgetStatus, setAllocation, setBudgetCategory } from "@/server/services/budgets";
import {
  bulkUpdate,
  confirmDraft,
  createRefund,
  createTransaction,
  createTransfer,
  deleteTransaction,
  getTransaction,
  listTransactions,
  listTrash,
  restoreTransaction,
  updateTransaction,
} from "@/server/services/transactions";

type Ctx = Context;

async function mkAccount(ctx: Ctx, currency = "USD", extra: Partial<typeof account.$inferInsert> = {}) {
  const [a] = await db
    .insert(account)
    .values({ householdId: ctx.householdId, name: `Acct ${currency}`, type: "bank", currency, ...extra })
    .returning();
  return a;
}
async function mkCategory(ctx: Ctx, name = "Groceries") {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name }).returning();
  return c;
}
async function mkRate(date: string, from: string, to: string, rate: string) {
  await db.insert(fxRate).values({ date, from, to, rate }).onConflictDoNothing();
}

describe("transactions: splits", () => {
  it("non-split gets exactly one split row; splits must sum to amount", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const c1 = await mkCategory(ctx, "A");
    const c2 = await mkCategory(ctx, "B");

    const single = await createTransaction(ctx, { accountId: a.id, date: "2025-03-01", amount: -1000, categoryId: c1.id });
    expect(single.splits).toHaveLength(1);
    expect(single.splits[0].amount).toBe(-1000n);
    expect(single.amountBase).toBe(-1000n);

    await expect(
      createTransaction(ctx, {
        accountId: a.id,
        date: "2025-03-01",
        amount: -1000,
        splits: [
          { categoryId: c1.id, amount: -600 },
          { categoryId: c2.id, amount: -300 },
        ],
      }),
    ).rejects.toThrow(ValidationError);

    const split = await createTransaction(ctx, {
      accountId: a.id,
      date: "2025-03-01",
      amount: -1000,
      splits: [
        { categoryId: c1.id, amount: -600 },
        { categoryId: c2.id, amount: -400 },
      ],
    });
    expect(split.splits.map((s) => s.amount).sort()).toEqual([-600n, -400n].sort());

    // update must re-validate
    await expect(
      updateTransaction(ctx, { id: split.id, splits: [{ categoryId: c1.id, amount: -1 }] }),
    ).rejects.toThrow(/sum/i);
    // changing amount on a multi-split without splits is rejected
    await expect(updateTransaction(ctx, { id: split.id, amount: -2000 })).rejects.toThrow(ValidationError);
  });

  it("creates payee by name once and reuses it; tags by id", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const [t] = await db.insert(tag).values({ householdId: ctx.householdId, name: "trip" }).returning();
    const t1 = await createTransaction(ctx, { accountId: a.id, date: "2025-03-01", amount: -100, payeeName: "Spinneys", tagIds: [t.id] });
    const t2 = await createTransaction(ctx, { accountId: a.id, date: "2025-03-02", amount: -100, payeeName: "spinneys" });
    expect(t1.payeeId).toBeTruthy();
    expect(t2.payeeId).toBe(t1.payeeId);
    expect(t1.tags.map((x) => x.id)).toEqual([t.id]);
  });
});

describe("transactions: FX", () => {
  it("uses nearest prior rate, inverse pair, and errors when none", async () => {
    const { ctx } = await makeUser();
    const eur = await mkAccount(ctx, "EUR");
    await mkRate("2025-01-01", "EUR", "USD", "1.1");
    await mkRate("2025-01-10", "EUR", "USD", "1.2");

    const t1 = await createTransaction(ctx, { accountId: eur.id, date: "2025-01-05", amount: -10000 });
    expect(t1.fxRate).toBe("1.100000000000");
    expect(t1.fxRateDate).toBe("2025-01-01");
    expect(t1.fxRateSource).toBe("auto");
    expect(t1.amountBase).toBe(-11000n);
    const t2 = await createTransaction(ctx, { accountId: eur.id, date: "2025-01-12", amount: -10000 });
    expect(t2.fxRateDate).toBe("2025-01-10");
    expect(t2.amountBase).toBe(-12000n);

    await expect(createTransaction(ctx, { accountId: eur.id, date: "2024-01-01", amount: -1 })).rejects.toThrow(
      "No FX rate for EUR->USD on/before 2024-01-01",
    );

    await mkRate("2025-01-01", "USD", "AED", "4");
    const inv = await db.transaction((tx) => resolveRate(tx, { from: "AED", to: "USD", date: "2025-02-01" }));
    expect(inv).toEqual({ rate: "0.25", rateDate: "2025-01-01", source: "auto" });
    const same = await db.transaction((tx) => resolveRate(tx, { from: "USD", to: "USD", date: "2025-02-01" }));
    expect(same.rate).toBe("1");
  });

  it("manual override persists across updates until cleared", async () => {
    const { ctx } = await makeUser();
    const eur = await mkAccount(ctx, "EUR");
    await mkRate("2025-01-01", "EUR", "USD", "1.1");

    const t = await createTransaction(ctx, { accountId: eur.id, date: "2025-01-05", amount: -10000, fxRate: "1.5" });
    expect(t.fxRateSource).toBe("manual");
    expect(t.amountBase).toBe(-15000n);

    const u = await updateTransaction(ctx, { id: t.id, amount: -20000, notes: "edited" });
    expect(u.fxRateSource).toBe("manual");
    expect(u.fxRate).toBe("1.500000000000");
    expect(u.amountBase).toBe(-30000n);
    expect(u.splits[0].amount).toBe(-20000n);
    expect(u.splits[0].amountBase).toBe(-30000n);

    const cleared = await updateTransaction(ctx, { id: t.id, fxRate: null });
    expect(cleared.fxRateSource).toBe("auto");
    expect(cleared.amountBase).toBe(-22000n);
  });
});

describe("transactions: transfers", () => {
  it("cross-currency transfer with fee; delete/restore moves the whole group", async () => {
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx, "USD");
    const eur = await mkAccount(ctx, "EUR");
    const fees = await mkCategory(ctx, "Fees");
    await mkRate("2025-02-01", "EUR", "USD", "1.1");

    const r = await createTransfer(ctx, {
      fromAccountId: usd.id,
      toAccountId: eur.id,
      date: "2025-02-02",
      amountFrom: 11000,
      amountTo: 10000,
      fee: { amount: 150, categoryId: fees.id },
    });
    expect(r.from.transferId).toBe(r.transferId);
    expect(r.to.transferId).toBe(r.transferId);
    expect(r.from.amount).toBe(-11000n);
    expect(r.to.amount).toBe(10000n);
    expect(r.from.type).toBe("transfer");
    expect(r.to.amountBase).toBe(11000n);
    expect(r.fee?.amount).toBe(-150n);
    expect(r.fee?.linkedToTransactionId).toBe(r.from.id);
    expect(r.fee?.splits[0].categoryId).toBe(fees.id);

    const got = await getTransaction(ctx, { id: r.from.id });
    expect(got.linked.transferLegs.map((x) => x.id)).toEqual([r.to.id]);
    expect(got.linked.fees.map((x) => x.id)).toEqual([r.fee!.id]);

    // cross-currency without amountTo, and same account, are rejected
    await expect(
      createTransfer(ctx, { fromAccountId: usd.id, toAccountId: eur.id, date: "2025-02-02", amountFrom: 100 }),
    ).rejects.toThrow(ValidationError);
    await expect(
      createTransfer(ctx, { fromAccountId: usd.id, toAccountId: usd.id, date: "2025-02-02", amountFrom: 100 }),
    ).rejects.toThrow(ValidationError);

    const del = await deleteTransaction(ctx, { id: r.to.id });
    expect(del.deleted.sort()).toEqual([r.from.id, r.to.id, r.fee!.id].sort());
    const list = await listTransactions(ctx, { accountIds: [usd.id, eur.id] });
    expect(list.total).toBe(0);
    const back = await restoreTransaction(ctx, { id: r.from.id });
    expect(back.restored).toHaveLength(3);
    expect((await listTransactions(ctx, { accountIds: [usd.id, eur.id] })).total).toBe(3);
  });

  it("same-currency transfer", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const b = await mkAccount(ctx);
    const r = await createTransfer(ctx, { fromAccountId: a.id, toAccountId: b.id, date: "2025-02-02", amountFrom: 500 });
    expect(r.to.amount).toBe(500n);
    expect(r.fee).toBeNull();
  });
});

describe("transactions: soft delete, list, drafts", () => {
  it("soft delete excludes from list and get; trash lists; restore returns", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTransaction(ctx, { accountId: a.id, date: "2025-03-01", amount: -100 });
    await deleteTransaction(ctx, { id: t.id });
    expect((await listTransactions(ctx, {})).items.map((x) => x.id)).not.toContain(t.id);
    await expect(getTransaction(ctx, { id: t.id })).rejects.toThrow(NotFoundError);
    expect((await listTrash(ctx, {})).items.map((x) => x.id)).toContain(t.id);
    await restoreTransaction(ctx, { id: t.id });
    expect((await listTransactions(ctx, {})).items.map((x) => x.id)).toContain(t.id);
    expect((await listTrash(ctx, {})).total).toBe(0);
  });

  it("filters, sorting, offset and cursor pagination, drafts", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const cat = await mkCategory(ctx);
    for (let i = 1; i <= 5; i++) {
      await createTransaction(ctx, {
        accountId: a.id,
        date: `2025-04-0${i}`,
        amount: -i * 100,
        notes: i === 3 ? "Coffee beans" : "other",
        categoryId: i % 2 ? cat.id : null,
      });
    }
    const draft = await createTransaction(ctx, { accountId: a.id, date: "2025-04-09", amount: -999, status: "draft" });

    const all = await listTransactions(ctx, {});
    expect(all.total).toBe(5);
    expect(all.items.map((x) => x.id)).not.toContain(draft.id);
    expect((await listTransactions(ctx, { includeDrafts: true })).total).toBe(6);
    expect((await listTransactions(ctx, { status: "draft" })).total).toBe(1);
    expect((await listTransactions(ctx, { text: "coffee" })).total).toBe(1);
    expect((await listTransactions(ctx, { categoryIds: [cat.id] })).total).toBe(3);
    expect((await listTransactions(ctx, { dateFrom: "2025-04-02", dateTo: "2025-04-04" })).total).toBe(3);
    expect((await listTransactions(ctx, { amountMin: 200, amountMax: 400 })).total).toBe(3);

    const p1 = await listTransactions(ctx, { limit: 2 });
    expect(p1.items.map((x) => x.date)).toEqual(["2025-04-05", "2025-04-04"]);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await listTransactions(ctx, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.items.map((x) => x.date)).toEqual(["2025-04-03", "2025-04-02"]);
    const p3 = await listTransactions(ctx, { limit: 2, cursor: p2.nextCursor! });
    expect(p3.items.map((x) => x.date)).toEqual(["2025-04-01"]);
    expect(p3.nextCursor).toBeNull();
    const off = await listTransactions(ctx, { limit: 2, offset: 2, sortDir: "asc" });
    expect(off.items.map((x) => x.date)).toEqual(["2025-04-03", "2025-04-04"]);
    await expect(listTransactions(ctx, { limit: 201 })).rejects.toThrow(ValidationError);

    const c = await confirmDraft(ctx, { id: draft.id });
    expect(c.status).toBe("cleared");
    await expect(confirmDraft(ctx, { id: draft.id })).rejects.toThrow();
  });
});

describe("transactions: bulk", () => {
  it("sets category/tag/status/project and deletes; enforces limits", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const cat = await mkCategory(ctx);
    const [tg] = await db.insert(tag).values({ householdId: ctx.householdId, name: "t" }).returning();
    const ts = [];
    for (let i = 0; i < 3; i++) ts.push(await createTransaction(ctx, { accountId: a.id, date: "2025-05-01", amount: -100, status: "pending" }));
    const ids = ts.map((t) => t.id);

    const r = await bulkUpdate(ctx, { ids, set: { categoryId: cat.id, addTagIds: [tg.id], status: "cleared" } });
    expect(r.updated).toBe(3);
    for (const id of ids) {
      const g = await getTransaction(ctx, { id });
      expect(g.status).toBe("cleared");
      expect(g.splits[0].categoryId).toBe(cat.id);
      expect(g.tags.map((x) => x.id)).toEqual([tg.id]);
    }

    await expect(bulkUpdate(ctx, { ids: Array.from({ length: 501 }, () => crypto.randomUUID()), set: { status: "cleared" } })).rejects.toThrow(
      ValidationError,
    );
    await expect(bulkUpdate(ctx, { ids: [crypto.randomUUID()], set: { status: "cleared" } })).rejects.toThrow(NotFoundError);
    await expect(bulkUpdate(ctx, { ids, set: { status: "cleared" }, delete: true })).rejects.toThrow(ValidationError);

    const d = await bulkUpdate(ctx, { ids, delete: true });
    expect(d.updated).toBe(3);
    expect((await listTransactions(ctx, {})).total).toBe(0);
  });
});

describe("transactions: refunds", () => {
  it("links a positive refund in the same category and caps the total", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const cat = await mkCategory(ctx);
    const orig = await createTransaction(ctx, { accountId: a.id, date: "2025-06-01", amount: -5000, categoryId: cat.id, payeeName: "Shop" });
    const ref = await createRefund(ctx, { originalId: orig.id, amount: 2000, date: "2025-06-05" });
    expect(ref.amount).toBe(2000n);
    expect(ref.refundOfTransactionId).toBe(orig.id);
    expect(ref.splits[0].categoryId).toBe(cat.id);
    expect(ref.payeeId).toBe(orig.payeeId);
    const g = await getTransaction(ctx, { id: orig.id });
    expect(g.linked.refunds.map((r) => r.id)).toEqual([ref.id]);
    expect((await getTransaction(ctx, { id: ref.id })).linked.refundOf?.id).toBe(orig.id);
    await expect(createRefund(ctx, { originalId: orig.id, amount: 3001 })).rejects.toThrow(ValidationError);
    await createRefund(ctx, { originalId: orig.id, amount: 3000 });
  });
});

describe("transactions: tenant isolation", () => {
  it("household B cannot read, update, delete, restore or list household A rows", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const acctA = await mkAccount(a.ctx);
    const acctB = await mkAccount(b.ctx);
    const t = await createTransaction(a.ctx, { accountId: acctA.id, date: "2025-07-01", amount: -100 });

    await expect(getTransaction(b.ctx, { id: t.id })).rejects.toThrow(NotFoundError);
    await expect(updateTransaction(b.ctx, { id: t.id, notes: "x" })).rejects.toThrow(NotFoundError);
    await expect(deleteTransaction(b.ctx, { id: t.id })).rejects.toThrow(NotFoundError);
    await expect(createRefund(b.ctx, { originalId: t.id, amount: 1 })).rejects.toThrow(NotFoundError);
    await expect(createTransaction(b.ctx, { accountId: acctA.id, date: "2025-07-01", amount: -1 })).rejects.toThrow(NotFoundError);
    await expect(
      createTransfer(b.ctx, { fromAccountId: acctB.id, toAccountId: acctA.id, date: "2025-07-01", amountFrom: 1 }),
    ).rejects.toThrow(NotFoundError);
    expect((await listTransactions(b.ctx, {})).total).toBe(0);

    await deleteTransaction(a.ctx, { id: t.id });
    await expect(restoreTransaction(b.ctx, { id: t.id })).rejects.toThrow(NotFoundError);
    expect((await listTrash(b.ctx, {})).total).toBe(0);
    expect((await listTrash(a.ctx, {})).total).toBe(1);
  });
});

describe("transactions: agent hidden accounts", () => {
  it("agent never sees rows on agent_visible=false accounts", async () => {
    const { ctx } = await makeUser();
    const agent: Ctx = { ...ctx, actor: "agent" };
    const visible = await mkAccount(ctx);
    const hidden = await mkAccount(ctx, "USD", { agentVisible: false });
    const tv = await createTransaction(ctx, { accountId: visible.id, date: "2025-08-01", amount: -100 });
    const th = await createTransaction(ctx, { accountId: hidden.id, date: "2025-08-01", amount: -200 });

    const ids = (await listTransactions(agent, {})).items.map((x) => x.id);
    expect(ids).toContain(tv.id);
    expect(ids).not.toContain(th.id);
    expect((await listTransactions(agent, {})).total).toBe(1);
    await expect(getTransaction(agent, { id: th.id })).rejects.toThrow(NotFoundError);
    await expect(createTransaction(agent, { accountId: hidden.id, date: "2025-08-01", amount: -1 })).rejects.toThrow(NotFoundError);
    await expect(updateTransaction(agent, { id: th.id, notes: "x" })).rejects.toThrow(NotFoundError);
    await expect(deleteTransaction(agent, { id: th.id })).rejects.toThrow(NotFoundError);
    // user ctx still sees both
    expect((await listTransactions(ctx, {})).total).toBe(2);
  });
});

describe("transactions: budget snapshot invalidation", () => {
  it("backdated edit changes budget status of later periods", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const c = await mkCategory(ctx, "Fun");
    const b = await createBudget(ctx, { name: "Monthly", method: "limits", periodType: "monthly" });
    await setBudgetCategory(ctx, { budgetId: b.id, categoryId: c.id, rolloverMode: "carry_both" });
    for (const p of ["2026-01-01", "2026-02-01"]) {
      await setAllocation(ctx, { budgetId: b.id, categoryId: c.id, periodStart: p, amount: 10000n });
    }
    const t = await createTransaction(ctx, { accountId: a.id, date: "2026-02-10", amount: -2000, categoryId: c.id });
    const avail = async () =>
      (await getBudgetStatus(ctx, { budgetId: b.id, periodStart: "2026-02-01" })).categories.find((x) => x.categoryId === c.id)!.available;
    expect(await avail()).toBe(18000n); // 10000 carried + 10000 - 2000
    await updateTransaction(ctx, { id: t.id, date: "2026-01-20" });
    expect(await avail()).toBe(20000n - 2000n); // moved to Jan: carry 8000 + 10000
    await updateTransaction(ctx, { id: t.id, amount: -5000 });
    expect(await avail()).toBe(15000n);
  });
});
