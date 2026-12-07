import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { changeRecord } from "@/db/schema/audit";
import { budgetAllocation, budgetCategory } from "@/db/schema/budgets";
import { category } from "@/db/schema/categorization";
import { goal, goalContribution } from "@/db/schema/planning";
import { transaction } from "@/db/schema/transactions";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { createBudget, setAllocation, setBudgetCategory } from "@/server/services/budgets";
import {
  applyAllocation,
  createAllocationRule,
  createIncomeSource,
  deleteAllocationRule,
  deleteIncomeSource,
  expectedVsActual,
  listAllocationRules,
  listIncomeSources,
  previewAllocation,
  reverseAllocation,
  updateAllocationRule,
  updateIncomeSource,
} from "@/server/services/income";
import { createTransaction } from "@/server/services/transactions";

async function fixture() {
  const { ctx } = await makeUser();
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Checking", type: "bank", currency: "USD" }).returning();
  const [s] = await db.insert(account).values({ householdId: ctx.householdId, name: "Savings", type: "bank", currency: "USD" }).returning();
  return { ctx, accountId: a!.id, savingsId: s!.id };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

function income(fx: Fx, payeeName: string, amount: number, date: string) {
  return createTransaction(fx.ctx, { accountId: fx.accountId, date, amount: BigInt(amount), payeeName, rawPayee: payeeName.toUpperCase() });
}

describe("income sources", () => {
  it("CRUD", async () => {
    const fx = await fixture();
    const s = await createIncomeSource(fx.ctx, { name: "Acme Payroll", expectedAmount: 300000n, currency: "usd", accountId: fx.accountId, dayOfMonth: 1 });
    expect(s.currency).toBe("USD");
    const u = await updateIncomeSource(fx.ctx, { id: s.id, expectedAmount: 310000n, isVariable: true });
    expect(u.expectedAmount).toBe(310000n);
    expect(u.isVariable).toBe(true);
    expect(await listIncomeSources(fx.ctx, {})).toHaveLength(1);
    await deleteIncomeSource(fx.ctx, { id: s.id });
    expect(await listIncomeSources(fx.ctx, {})).toHaveLength(0);
  });

  it("expected vs actual per source, with trailing average for variable income", async () => {
    const fx = await fixture();
    const salary = await createIncomeSource(fx.ctx, { name: "Acme Payroll", expectedAmount: 300000n, currency: "USD", accountId: fx.accountId, dayOfMonth: 1 });
    const gig = await createIncomeSource(fx.ctx, { name: "Freelance", expectedAmount: 100000n, currency: "USD", isVariable: true, dayOfMonth: 20 });
    await income(fx, "Acme Payroll", 300000, "2026-03-01");
    await income(fx, "Acme Payroll", 290000, "2026-04-01");
    await income(fx, "Freelance", 60000, "2026-03-20");
    await income(fx, "Freelance", 90000, "2025-12-20"); // inside trailing window of 6 months before 2026-03-01
    await income(fx, "Freelance", 30000, "2026-01-20");
    await createTransaction(fx.ctx, { accountId: fx.savingsId, date: "2026-03-10", amount: 5000n, payeeName: "Lottery" }); // matches nothing

    const r = await expectedVsActual(fx.ctx, { period: { from: "2026-03-01", to: "2026-03-31" } });
    const s = r.sources.find((x) => x.sourceId === salary.id)!;
    expect(s).toMatchObject({ occurrences: 1, expected: 300000n, received: 300000n, variance: 0n, trailingAverage: null });
    const g = r.sources.find((x) => x.sourceId === gig.id)!;
    expect(g).toMatchObject({ expected: 100000n, received: 60000n, variance: -40000n });
    expect(g.trailingAverage).toBe(20000n); // (90000 + 30000) / 6
    expect(r.unmatchedBase).toBe(5000n);

    const two = await expectedVsActual(fx.ctx, { period: { from: "2026-03-01", to: "2026-04-30" }, sourceId: salary.id });
    expect(two.sources).toHaveLength(1);
    expect(two.sources[0]).toMatchObject({ occurrences: 2, expected: 600000n, received: 590000n, variance: -10000n });
  });

  it("matches by account when the payee name does not match", async () => {
    const fx = await fixture();
    const src = await createIncomeSource(fx.ctx, { name: "Employer", expectedAmount: 1000n, currency: "USD", accountId: fx.accountId });
    await income(fx, "Some Bank Transfer", 1000, "2026-03-05");
    const r = await expectedVsActual(fx.ctx, { period: { from: "2026-03-01", to: "2026-03-31" } });
    expect(r.sources.find((x) => x.sourceId === src.id)!.received).toBe(1000n);
  });

  it("rejects a period that ends before it starts", async () => {
    const fx = await fixture();
    await expect(expectedVsActual(fx.ctx, { period: { from: "2026-03-31", to: "2026-03-01" } })).rejects.toBeInstanceOf(ValidationError);
  });
});

async function allocationFixture() {
  const fx = await fixture();
  const [c] = await db.insert(category).values({ householdId: fx.ctx.householdId, name: "Rent" }).returning();
  const b = await createBudget(fx.ctx, { name: "Monthly", method: "envelope", periodType: "monthly" });
  await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c!.id });
  const [bc] = await db.select().from(budgetCategory).where(eq(budgetCategory.budgetId, b.id));
  const [g] = await db
    .insert(goal)
    .values({ householdId: fx.ctx.householdId, name: "Holiday", targetAmount: 500000n, currency: "USD" })
    .returning();
  const src = await createIncomeSource(fx.ctx, { name: "Acme Payroll", expectedAmount: 100000n, currency: "USD", accountId: fx.accountId });
  const rule = await createAllocationRule(fx.ctx, {
    incomeSourceId: src.id,
    name: "Paycheck",
    targets: [
      { kind: "budget_category", targetId: bc!.id, fixedAmount: "20000" },
      { kind: "goal", targetId: g!.id, percent: "50" },
      { kind: "account", targetId: fx.savingsId, percent: "25" },
    ],
  });
  const pay = await income(fx, "Acme Payroll", 100000, "2026-03-15");
  return { fx, budgetId: b.id, bcId: bc!.id, goalId: g!.id, src, rule, pay };
}

describe("allocation", () => {
  it("rule CRUD validates targets", async () => {
    const { fx, src, rule } = await allocationFixture();
    expect(await listAllocationRules(fx.ctx, { incomeSourceId: src.id })).toHaveLength(1);
    await expect(
      createAllocationRule(fx.ctx, { incomeSourceId: src.id, name: "x", targets: [{ kind: "goal", targetId: crypto.randomUUID(), percent: "10" }] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      createAllocationRule(fx.ctx, {
        incomeSourceId: src.id,
        name: "x",
        targets: [
          { kind: "account", targetId: fx.savingsId, percent: "70" },
          { kind: "account", targetId: fx.accountId, percent: "40" },
        ],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      createAllocationRule(fx.ctx, { incomeSourceId: src.id, name: "x", targets: [{ kind: "account", targetId: fx.savingsId }] as never }),
    ).rejects.toBeInstanceOf(ValidationError);
    const u = await updateAllocationRule(fx.ctx, { id: rule.id, enabled: false });
    expect(u.enabled).toBe(false);
    await deleteAllocationRule(fx.ctx, { id: rule.id });
    expect(await listAllocationRules(fx.ctx, {})).toHaveLength(0);
  });

  it("preview: fixed first, percent of remainder, rest unassigned; writes nothing", async () => {
    const { fx, pay } = await allocationFixture();
    const p = await previewAllocation(fx.ctx, { transactionId: pay.id });
    expect(p.total).toBe(100000n);
    expect(p.items.map((i) => i.amount)).toEqual([20000n, 40000n, 20000n]);
    expect(p.items.map((i) => i.label)).toEqual(["Rent", "Holiday", "Savings"]);
    expect(p.unassigned).toBe(20000n);
    expect(await db.select().from(budgetAllocation).where(eq(budgetAllocation.householdId, fx.ctx.householdId))).toHaveLength(0);
  });

  it("apply creates rows in one change set; reverse undoes them; can re-apply", async () => {
    const { fx, bcId, goalId, pay } = await allocationFixture();
    const out = await applyAllocation(fx.ctx, { transactionId: pay.id });

    const allocs = await db.select().from(budgetAllocation).where(eq(budgetAllocation.budgetCategoryId, bcId));
    expect(allocs).toHaveLength(1);
    expect(allocs[0]!.amount).toBe(20000n);
    expect(allocs[0]!.periodStart).toBe("2026-03-01");

    const contribs = await db.select().from(goalContribution).where(eq(goalContribution.goalId, goalId));
    expect(contribs).toHaveLength(1);
    expect(contribs[0]!.amount).toBe(40000n);
    expect(contribs[0]!.transactionId).toBe(pay.id);

    const transfers = await db
      .select()
      .from(transaction)
      .where(and(eq(transaction.householdId, fx.ctx.householdId), eq(transaction.type, "transfer")));
    expect(transfers).toHaveLength(2);
    expect(transfers.map((t) => t.amount).sort()).toEqual([-20000n, 20000n].sort());
    expect(new Set(transfers.map((t) => t.transferId)).size).toBe(1);
    expect(transfers.find((t) => t.amount > 0n)!.accountId).toBe(fx.savingsId);

    // single change set holds every created row
    const recs = await db.select().from(changeRecord).where(eq(changeRecord.changeSetId, out.changeSetId));
    const entities = recs.map((r) => r.entity);
    expect(entities).toEqual(expect.arrayContaining(["budget_allocation", "goal_contribution", "transaction", "income_allocation"]));
    expect(entities.filter((e) => e === "transaction")).toHaveLength(2);

    await expect(applyAllocation(fx.ctx, { transactionId: pay.id })).rejects.toBeInstanceOf(ConflictError);

    await reverseAllocation(fx.ctx, { transactionId: pay.id });
    expect(await db.select().from(budgetAllocation).where(eq(budgetAllocation.budgetCategoryId, bcId))).toHaveLength(0);
    expect(await db.select().from(goalContribution).where(and(eq(goalContribution.goalId, goalId), isNull(goalContribution.deletedAt)))).toHaveLength(0);
    const live = await db
      .select()
      .from(transaction)
      .where(and(eq(transaction.householdId, fx.ctx.householdId), eq(transaction.type, "transfer"), isNull(transaction.deletedAt)));
    expect(live).toHaveLength(0);
    await expect(reverseAllocation(fx.ctx, { transactionId: pay.id })).rejects.toBeInstanceOf(NotFoundError);

    await applyAllocation(fx.ctx, { transactionId: pay.id });
    expect(await db.select().from(budgetAllocation).where(eq(budgetAllocation.budgetCategoryId, bcId))).toHaveLength(1);
  });

  it("adds onto an existing envelope allocation and restores it on reverse", async () => {
    const { fx, budgetId, bcId, pay } = await allocationFixture();
    const [bcRow] = await db.select().from(budgetCategory).where(eq(budgetCategory.id, bcId));
    await setAllocation(fx.ctx, { budgetId, categoryId: bcRow!.categoryId, periodStart: "2026-03-01", amount: 5000n });
    await applyAllocation(fx.ctx, { transactionId: pay.id });
    const [a] = await db.select().from(budgetAllocation).where(eq(budgetAllocation.budgetCategoryId, bcId));
    expect(a!.amount).toBe(25000n);
    await reverseAllocation(fx.ctx, { transactionId: pay.id });
    const [b] = await db.select().from(budgetAllocation).where(eq(budgetAllocation.budgetCategoryId, bcId));
    expect(b!.amount).toBe(5000n);
  });

  it("rejects non-income transactions and skips currency mismatches", async () => {
    const { fx, src } = await allocationFixture();
    const spend = await createTransaction(fx.ctx, { accountId: fx.accountId, date: "2026-03-16", amount: -500n, payeeName: "Shop" });
    await expect(previewAllocation(fx.ctx, { transactionId: spend.id })).rejects.toBeInstanceOf(ValidationError);

    const [eur] = await db.insert(account).values({ householdId: fx.ctx.householdId, name: "Euro", type: "bank", currency: "EUR" }).returning();
    const r2 = await createAllocationRule(fx.ctx, {
      incomeSourceId: src.id,
      name: "Euro only",
      targets: [{ kind: "account", targetId: eur!.id, percent: "100" }],
    });
    const pay = await income(fx, "Acme Payroll", 1000, "2026-03-17");
    const p = await previewAllocation(fx.ctx, { transactionId: pay.id, ruleId: r2.id });
    expect(p.items[0]!.amount).toBe(0n);
    expect(p.items[0]!.skipped).toMatch(/Currency mismatch/);
    expect(p.unassigned).toBe(1000n);
  });
});

describe("tenant isolation", () => {
  it("household B cannot see or touch household A income data", async () => {
    const { fx: a, src, rule, pay } = await allocationFixture();
    const b = await fixture();

    expect(await listIncomeSources(b.ctx, {})).toHaveLength(0);
    expect(await listAllocationRules(b.ctx, {})).toHaveLength(0);
    await expect(updateIncomeSource(b.ctx, { id: src.id, name: "hax" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteIncomeSource(b.ctx, { id: src.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateAllocationRule(b.ctx, { id: rule.id, enabled: false })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteAllocationRule(b.ctx, { id: rule.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      createAllocationRule(b.ctx, { incomeSourceId: src.id, name: "x", targets: [{ kind: "account", targetId: b.savingsId, percent: "10" }] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      createAllocationRule(b.ctx, { incomeSourceId: (await createIncomeSource(b.ctx, { name: "Mine", currency: "USD" })).id, name: "x", targets: [{ kind: "account", targetId: a.savingsId, percent: "10" }] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(previewAllocation(b.ctx, { transactionId: pay.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(applyAllocation(b.ctx, { transactionId: pay.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(reverseAllocation(b.ctx, { transactionId: pay.id })).rejects.toBeInstanceOf(NotFoundError);

    const r = await expectedVsActual(b.ctx, { period: { from: "2026-03-01", to: "2026-03-31" } });
    expect(r.sources.map((x) => x.sourceId)).not.toContain(src.id);
    expect(r.unmatchedBase).toBe(0n);

    // A's data untouched
    expect(await listIncomeSources(a.ctx, {})).toHaveLength(1);
  });
});
