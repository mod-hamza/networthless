import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category } from "@/db/schema/categorization";
import { fxRate } from "@/db/schema/money";
import { transactionSplit } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import { contactLedger, createSharedExpense, listBalances, settleUp } from "@/server/services/shared-expenses";
import { createContact, deleteContact, getContact, listContacts, updateContact } from "@/server/services/contacts";
import { createProject, deleteProject, listProjects, projectSummary, updateProject } from "@/server/services/projects";
import {
  listOutstandingReimbursements,
  markReimbursable,
  matchReimbursement,
} from "@/server/services/reimbursements";
import { createTransaction, getTransaction } from "@/server/services/transactions";

async function mkAccount(ctx: Context, currency = "USD") {
  const [a] = await db
    .insert(account)
    .values({ householdId: ctx.householdId, name: `Acct ${currency}`, type: "bank", currency })
    .returning();
  return a;
}
async function mkCategory(ctx: Context, name = "Dining") {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name }).returning();
  return c;
}
async function mkRate() {
  await db.insert(fxRate).values({ date: "2025-01-01", from: "EUR", to: "USD", rate: "1.1" }).onConflictDoNothing();
}

describe("shared expenses", () => {
  it("equal split gives the remainder to the first participant; owner pays", async () => {
    const { ctx } = await makeUser();
    const acct = await mkAccount(ctx);
    const dining = await mkCategory(ctx);
    const a = await createContact(ctx, { name: "Ann" });
    const b = await createContact(ctx, { name: "Bob" });

    const exp = await createSharedExpense(ctx, {
      payer: "me",
      total: 1000,
      currency: "USD",
      date: "2025-03-01",
      description: "Dinner",
      categoryId: dining.id,
      accountId: acct.id,
      splitMode: "equal",
      participants: [{ contactId: "me" }, { contactId: a.id }, { contactId: b.id }],
    });
    const byContact = new Map(exp.shares.map((s) => [s.contactId, s.amount]));
    expect(byContact.get(null)).toBe(334n);
    expect(byContact.get(a.id)).toBe(333n);
    expect(byContact.get(b.id)).toBe(333n);
    expect(exp.shares.reduce((s, x) => s + x.amount, 0n)).toBe(1000n);

    const balances = await listBalances(ctx, {});
    expect(balances).toEqual(
      expect.arrayContaining([
        { contactId: a.id, currency: "USD", balance: 333n },
        { contactId: b.id, currency: "USD", balance: 333n },
      ]),
    );
  });

  it("only the owner share counts toward category spend; the rest is a receivable", async () => {
    const { ctx } = await makeUser();
    const acct = await mkAccount(ctx);
    const dining = await mkCategory(ctx);
    const a = await createContact(ctx, { name: "Ann" });

    const exp = await createSharedExpense(ctx, {
      payer: "me",
      total: 9000,
      currency: "USD",
      date: "2025-03-02",
      description: "Hotel",
      categoryId: dining.id,
      accountId: acct.id,
      splitMode: "percent",
      participants: [
        { contactId: "me", value: 25 },
        { contactId: a.id, value: 75 },
      ],
    });
    const t = await getTransaction(ctx, { id: exp.transactionId! });
    expect(t.amount).toBe(-9000n);
    const categorised = t.splits.filter((s) => s.categoryId === dining.id);
    expect(categorised).toHaveLength(1);
    expect(categorised[0]!.amount).toBe(-2250n);
    const receivable = t.splits.find((s) => s.note === `receivable:${a.id}`)!;
    expect(receivable.categoryId).toBeNull();
    expect(receivable.excludeFromBudget).toBe(true);
    expect(receivable.amount).toBe(-6750n);
  });

  it("contact paid: no transaction, owner owes their share; balances never net across currencies", async () => {
    await mkRate();
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx, "USD");
    const a = await createContact(ctx, { name: "Ann" });

    await createSharedExpense(ctx, {
      payer: "me",
      total: 3000,
      currency: "USD",
      date: "2025-03-03",
      description: "Cab",
      accountId: usd.id,
      participants: [{ contactId: "me" }, { contactId: a.id }],
    });
    const owed = await createSharedExpense(ctx, {
      payer: a.id,
      total: 2000,
      currency: "EUR",
      date: "2025-03-04",
      description: "Tickets",
      participants: [{ contactId: "me" }, { contactId: a.id }],
    });
    expect(owed.transactionId).toBeNull();

    const mine = (await listBalances(ctx, {})).filter((b) => b.contactId === a.id);
    expect(mine).toHaveLength(2);
    expect(mine.find((b) => b.currency === "USD")!.balance).toBe(1500n);
    expect(mine.find((b) => b.currency === "EUR")!.balance).toBe(-1000n);

    const ledger = await contactLedger(ctx, { contactId: a.id });
    expect(ledger.entries).toHaveLength(2);
    expect(ledger.balances).toHaveLength(2);
  });

  it("settle up zeroes the balance and records an income transaction", async () => {
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx, "USD");
    const a = await createContact(ctx, { name: "Ann" });
    await createSharedExpense(ctx, {
      payer: "me",
      total: 4000,
      currency: "USD",
      date: "2025-03-05",
      description: "Groceries",
      accountId: usd.id,
      participants: [{ contactId: "me" }, { contactId: a.id }],
    });

    await settleUp(ctx, { contactId: a.id, currency: "USD", amount: 500, date: "2025-03-06" });
    expect((await listBalances(ctx, {})).find((b) => b.contactId === a.id)!.balance).toBe(1500n);

    const s = await settleUp(ctx, { contactId: a.id, currency: "USD", amount: 1500, accountId: usd.id, date: "2025-03-07" });
    expect(s.amount).toBe(1500n);
    expect(s.transactionId).not.toBeNull();
    const t = await getTransaction(ctx, { id: s.transactionId! });
    expect(t.amount).toBe(1500n);
    expect(t.type).toBe("income");
    expect((await listBalances(ctx, {})).filter((b) => b.contactId === a.id)).toHaveLength(0);

    await expect(settleUp(ctx, { contactId: a.id, currency: "USD", amount: 1 })).rejects.toThrow(ValidationError);
  });

  it("rejects bad splits and mismatched account currency", async () => {
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx, "USD");
    const a = await createContact(ctx, { name: "Ann" });
    const base = {
      payer: "me" as const,
      total: 1000,
      currency: "USD",
      date: "2025-03-01",
      description: "x",
      accountId: usd.id,
    };
    await expect(
      createSharedExpense(ctx, { ...base, splitMode: "percent", participants: [{ contactId: "me", value: 50 }, { contactId: a.id, value: 40 }] }),
    ).rejects.toThrow(ValidationError);
    await expect(
      createSharedExpense(ctx, { ...base, currency: "EUR", participants: [{ contactId: "me" }, { contactId: a.id }] }),
    ).rejects.toThrow(ValidationError);
  });
});

describe("projects", () => {
  it("summarises spend vs budget, by category, by day and per currency; receivables excluded", async () => {
    await mkRate();
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx, "USD");
    const eur = await mkAccount(ctx, "EUR");
    const food = await mkCategory(ctx, "Food");
    const fun = await mkCategory(ctx, "Fun");
    const a = await createContact(ctx, { name: "Ann" });
    const p = await createProject(ctx, {
      name: "Lisbon",
      startDate: "2025-04-01",
      endDate: "2025-04-10",
      budgetAmount: 100000,
      budgetCurrency: "USD",
    });
    expect(p.excludeFromBudgets).toBe(false);

    await createTransaction(ctx, { accountId: usd.id, date: "2025-04-02", amount: -5000, categoryId: food.id, projectId: p.id });
    await createTransaction(ctx, { accountId: usd.id, date: "2025-04-03", amount: -3000, categoryId: fun.id, projectId: p.id });
    await createTransaction(ctx, { accountId: eur.id, date: "2025-04-03", amount: -2000, categoryId: food.id, projectId: p.id });
    // Shared dinner 6000 split in half: only 3000 is spending.
    await createSharedExpense(ctx, {
      payer: "me",
      total: 6000,
      currency: "USD",
      date: "2025-04-04",
      description: "Dinner",
      categoryId: food.id,
      projectId: p.id,
      accountId: usd.id,
      participants: [{ contactId: "me" }, { contactId: a.id }],
    });

    const sum = await projectSummary(ctx, { id: p.id });
    expect(sum.spent).toBe(11000n); // 5000 + 3000 + 3000 (USD only)
    expect(sum.remaining).toBe(89000n);
    expect(sum.pct).toBe(11);
    expect(sum.perCurrency).toEqual([
      { currency: "EUR", spent: 2000n },
      { currency: "USD", spent: 11000n },
    ]);
    const foodUsd = sum.byCategory.find((c) => c.name === "Food" && c.currency === "USD")!;
    expect(foodUsd.spent).toBe(8000n);
    expect(sum.byCategory.some((c) => c.name === "Uncategorized")).toBe(false);
    const day3 = sum.byDay.filter((d) => d.date === "2025-04-03");
    expect(day3).toHaveLength(2);

    const list = await listProjects(ctx, {});
    expect(list[0]!.spent).toBe(11000n);
  });

  it("exclude-from-budgets toggle syncs tagged splits", async () => {
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx);
    const p = await createProject(ctx, { name: "Trip" });
    const t = await createTransaction(ctx, { accountId: usd.id, date: "2025-04-02", amount: -1000, projectId: p.id });
    await updateProject(ctx, { id: p.id, excludeFromBudgets: true });
    const [s] = await db.select().from(transactionSplit).where(eq(transactionSplit.transactionId, t.id));
    expect(s!.excludeFromBudget).toBe(true);
  });
});

describe("reimbursements", () => {
  it("expected then received when matched to an incoming payment", async () => {
    const { ctx } = await makeUser();
    const usd = await mkAccount(ctx);
    const exp = await createTransaction(ctx, { accountId: usd.id, date: "2025-05-01", amount: -8000 });
    await markReimbursable(ctx, { transactionId: exp.id, expectedAmount: 6000 });
    const out = await listOutstandingReimbursements(ctx, {});
    expect(out).toHaveLength(1);
    expect(out[0]!.expected).toBe(6000n);

    const inc = await createTransaction(ctx, { accountId: usd.id, date: "2025-05-10", amount: 6000 });
    const done = await matchReimbursement(ctx, { transactionId: exp.id, incomingTransactionId: inc.id });
    expect(done.reimbursementStatus).toBe("received");
    expect(done.reimbursedAmount).toBe(6000n);
    expect(await listOutstandingReimbursements(ctx, {})).toHaveLength(0);
  });
});

describe("tenant isolation", () => {
  it("household B cannot touch household A rows", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const acct = await mkAccount(A.ctx);
    const c = await createContact(A.ctx, { name: "Ann" });
    const p = await createProject(A.ctx, { name: "Secret" });
    await createSharedExpense(A.ctx, {
      payer: "me",
      total: 1000,
      currency: "USD",
      date: "2025-03-01",
      description: "x",
      accountId: acct.id,
      participants: [{ contactId: "me" }, { contactId: c.id }],
    });
    const tx = await createTransaction(A.ctx, { accountId: acct.id, date: "2025-03-01", amount: -500 });

    await expect(getContact(B.ctx, { id: c.id })).rejects.toThrow(NotFoundError);
    await expect(updateContact(B.ctx, { id: c.id, name: "Hax" })).rejects.toThrow(NotFoundError);
    await expect(deleteContact(B.ctx, { id: c.id })).rejects.toThrow(NotFoundError);
    await expect(contactLedger(B.ctx, { contactId: c.id })).rejects.toThrow(NotFoundError);
    await expect(settleUp(B.ctx, { contactId: c.id, currency: "USD", amount: 1, direction: "paid" })).rejects.toThrow(NotFoundError);
    await expect(
      createSharedExpense(B.ctx, {
        payer: c.id,
        total: 100,
        currency: "USD",
        date: "2025-03-01",
        description: "x",
        participants: [{ contactId: "me" }, { contactId: c.id }],
      }),
    ).rejects.toThrow(NotFoundError);
    await expect(projectSummary(B.ctx, { id: p.id })).rejects.toThrow(NotFoundError);
    await expect(updateProject(B.ctx, { id: p.id, name: "Hax" })).rejects.toThrow(NotFoundError);
    await expect(deleteProject(B.ctx, { id: p.id })).rejects.toThrow(NotFoundError);
    await expect(markReimbursable(B.ctx, { transactionId: tx.id, expectedAmount: 100 })).rejects.toThrow(NotFoundError);

    expect(await listContacts(B.ctx, {})).toHaveLength(0);
    expect(await listBalances(B.ctx, {})).toHaveLength(0);
    expect(await listProjects(B.ctx, {})).toHaveLength(0);
    // A still has everything.
    expect(await listContacts(A.ctx, {})).toHaveLength(1);
  });
});
