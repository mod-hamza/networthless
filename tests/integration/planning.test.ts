import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { notification } from "@/db/schema/notifications";
import { debtPlan, goal, scenario } from "@/db/schema/planning";
import { recurringTemplate } from "@/db/schema/recurring";
import { NotFoundError, ValidationError } from "@/server/errors";
import { createDebtPlan, deleteDebtPlan, runDebtPlan, updateDebtPlan } from "@/server/services/debt-plans";
import { baselineForecast } from "@/server/services/forecast";
import { addContribution, createGoal, deleteGoal, getGoal, listGoals, updateGoal } from "@/server/services/goals";
import { addAssetValue, addPricePoint, createHolding, deleteHolding, listHoldings, updateHolding } from "@/server/services/holdings";
import { creditCardCycle, simulateExtraPayment } from "@/server/services/loans";
import { history, rebuildSnapshots, snapshotAllHouseholds, snapshotNetWorth } from "@/server/services/networth";
import { compareScenarios, createScenario, deleteScenario, getScenario, runScenario, updateScenario } from "@/server/services/scenarios";
import { createTransaction } from "@/server/services/transactions";

async function insertAccount(householdId: string, v: Partial<typeof account.$inferInsert> & { name: string; type: typeof account.$inferInsert.type }) {
  const [a] = await db
    .insert(account)
    .values({ householdId, currency: "USD", ...v })
    .returning();
  return a!;
}

/** Loan: 100.00 owed, 12% APR (1% a month), 50.00 payment. */
async function loanFixture() {
  const { ctx } = await makeUser();
  const loan = await insertAccount(ctx.householdId, {
    name: "Car loan",
    type: "loan",
    openingBalance: -10000n,
    apr: "12.0000",
    loanPaymentAmount: 5000n,
  });
  return { ctx, loan };
}

describe("goals", () => {
  it("computes required monthly, projected completion and milestones", async () => {
    const { ctx } = await makeUser();
    const g = await createGoal(ctx, { name: "Holiday", targetAmount: 120000n, deadline: "2027-01-15" });
    expect(g.currency).toBe("USD");

    const r1 = await addContribution(ctx, { goalId: g.id, amount: 30000n, date: "2026-01-10" });
    expect(r1.crossed).toEqual([25]);
    expect(r1.reached).toBe(false);

    const [v] = await listGoals(ctx, { today: "2026-01-15" });
    expect(v!.savedMinor).toBe(30000n);
    expect(v!.progressBps).toBe(2500);
    // (120000 - 30000) / 12 months = 7500
    expect(v!.requiredMonthly).toBe(7500n);
    // 30000 in the last 90 days over 3 months = 10000 a month; 90000 / 10000 = 9 months
    expect(v!.monthlyPace).toBe(10000n);
    expect(v!.projected).toEqual({ months: 9, date: "2026-10-15" });

    const r2 = await addContribution(ctx, { goalId: g.id, amount: 60000n, date: "2026-01-11" });
    expect(r2.crossed).toEqual([50, 75]);
    const r3 = await addContribution(ctx, { goalId: g.id, amount: 30000n, date: "2026-01-12" });
    expect(r3.crossed).toEqual([100]);
    expect(r3.reached).toBe(true);
    expect(r3.goal.status).toBe("achieved");

    const notes = await db
      .select()
      .from(notification)
      .where(and(eq(notification.householdId, ctx.householdId), eq(notification.event, "goal_milestone")));
    expect(notes).toHaveLength(4);

    const detail = await getGoal(ctx, { id: g.id, today: "2026-01-15" });
    expect(detail.contributions).toHaveLength(3);
    expect(detail.goal.remainingMinor).toBe(0n);
  });

  it("follows a linked account balance and refuses manual contributions", async () => {
    const { ctx } = await makeUser();
    const savings = await insertAccount(ctx.householdId, { name: "Savings", type: "bank", openingBalance: 25000n });
    const g = await createGoal(ctx, { name: "Buffer", targetAmount: 100000n, accountId: savings.id });
    const [v] = await listGoals(ctx, {});
    expect(v!.linked).toBe(true);
    expect(v!.savedMinor).toBe(25000n);
    expect(v!.progressBps).toBe(2500);
    await expect(addContribution(ctx, { goalId: g.id, amount: 100n })).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a zero contribution and a non-positive target", async () => {
    const { ctx } = await makeUser();
    await expect(createGoal(ctx, { name: "X", targetAmount: 0n })).rejects.toBeInstanceOf(ValidationError);
    const g = await createGoal(ctx, { name: "Y", targetAmount: 100n });
    await expect(addContribution(ctx, { goalId: g.id, amount: 0n })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("holdings", () => {
  it("values positions from manual prices and flags stale ones", async () => {
    const { ctx } = await makeUser();
    const inv = await insertAccount(ctx.householdId, { name: "Broker", type: "investment" });
    const h = await createHolding(ctx, { accountId: inv.id, assetName: "Index fund", quantity: "10" });
    const never = await listHoldings(ctx, { today: "2026-02-01" });
    expect(never[0]!.stale).toBe(true);
    expect(never[0]!.valueMinor).toBeNull();

    await addPricePoint(ctx, { holdingId: h.id, price: "5.50", date: "2026-01-20" });
    const [old] = await listHoldings(ctx, { today: "2026-02-01" });
    expect(old!.valueMinor).toBe(5500n); // 10 x 5.50 = 55.00
    expect(old!.daysSincePrice).toBe(12);
    expect(old!.stale).toBe(true);

    await addPricePoint(ctx, { holdingId: h.id, price: "6", date: "2026-01-30" });
    await addPricePoint(ctx, { holdingId: h.id, price: "6.10", date: "2026-01-30" }); // same day replaces
    const [fresh] = await listHoldings(ctx, { today: "2026-02-01" });
    expect(fresh!.latestPrice).toBe("6.100000000000");
    expect(fresh!.valueMinor).toBe(6100n);
    expect(fresh!.stale).toBe(false);
    expect((await listHoldings(ctx, { today: "2026-02-01", staleDays: 1 }))[0]!.stale).toBe(true);

    await updateHolding(ctx, { id: h.id, quantity: "20" });
    expect((await listHoldings(ctx, { today: "2026-02-01" }))[0]!.valueMinor).toBe(12200n);
    await deleteHolding(ctx, { id: h.id });
    expect(await listHoldings(ctx, {})).toHaveLength(0);
  });

  it("keeps dated values for asset accounts only", async () => {
    const { ctx } = await makeUser();
    const house = await insertAccount(ctx.householdId, { name: "Flat", type: "asset" });
    const bank = await insertAccount(ctx.householdId, { name: "Bank", type: "bank" });
    await addAssetValue(ctx, { accountId: house.id, value: 30000000n, date: "2026-01-01" });
    await expect(addAssetValue(ctx, { accountId: bank.id, value: 1n })).rejects.toBeInstanceOf(ValidationError);
    await expect(createHolding(ctx, { accountId: bank.id, assetName: "x", quantity: "1" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("net worth snapshots", () => {
  it("snapshots per account and builds history from them", async () => {
    const { ctx } = await makeUser();
    const bank = await insertAccount(ctx.householdId, { name: "Checking", type: "bank", openingBalance: 50000n });
    await insertAccount(ctx.householdId, { name: "Card", type: "credit_card", openingBalance: -20000n });
    await createTransaction(ctx, { accountId: bank.id, date: "2026-01-09", amount: -1000n, payeeName: "Shop" });
    await createTransaction(ctx, { accountId: bank.id, date: "2026-01-11", amount: 5000n, payeeName: "Boss" });

    const one = await snapshotNetWorth(ctx, { date: "2026-01-10" });
    expect(one.written).toBe(2);
    const rebuilt = await rebuildSnapshots(ctx, { fromDate: "2026-01-08", toDate: "2026-01-12" });
    expect(rebuilt.written).toBe(10);
    await rebuildSnapshots(ctx, { fromDate: "2026-01-08", toDate: "2026-01-12" }); // idempotent

    const h = await history(ctx, { from: "2026-01-08", to: "2026-01-12" });
    expect(h.baseCurrency).toBe("USD");
    expect(h.points.map((p) => [p.date, p.assets, p.liabilities, p.net])).toEqual([
      ["2026-01-08", "50000", "-20000", "30000"],
      ["2026-01-09", "49000", "-20000", "29000"],
      ["2026-01-10", "49000", "-20000", "29000"],
      ["2026-01-11", "54000", "-20000", "34000"],
      ["2026-01-12", "54000", "-20000", "34000"],
    ]);
    expect(h.points[3]!.byType).toEqual({ bank: "54000", credit_card: "-20000" });

    const all = await snapshotAllHouseholds({ now: new Date("2026-03-01T12:00:00Z") });
    expect(all.find((r) => r.householdId === ctx.householdId)).toMatchObject({ ok: true, written: 2 });
  });

  it("prices investments by the latest price on or before each day", async () => {
    const { ctx } = await makeUser();
    const inv = await insertAccount(ctx.householdId, { name: "Broker", type: "investment" });
    const h = await createHolding(ctx, { accountId: inv.id, assetName: "Fund", quantity: "10" });
    await addPricePoint(ctx, { holdingId: h.id, price: "5.50", date: "2026-02-02" });
    await rebuildSnapshots(ctx, { fromDate: "2026-02-01", toDate: "2026-02-03" });
    const { points } = await history(ctx, { from: "2026-02-01", to: "2026-02-03" });
    expect(points.map((p) => p.net)).toEqual(["0", "5500", "5500"]);
  });
});

describe("loans and cards", () => {
  it("simulates an extra payment against the baseline", async () => {
    const { ctx, loan } = await loanFixture();
    // 10000 +100 -5000 = 5100; +51 -5000 = 151; +2 (1.51 half-even) = 153 paid. 3 months, 153 interest.
    // With +5000/month: 10100 - 10000 = 100; +1 = 101 paid. 2 months, 101 interest.
    const r = await simulateExtraPayment(ctx, { accountId: loan.id, extraMonthly: 5000n, today: "2026-01-31" });
    expect(r.aprBps).toBe(1200);
    expect(r.balance).toBe(10000n);
    expect(r.result.baselineMonths).toBe(3);
    expect(r.result.baselineInterest).toBe(153n);
    expect(r.result.newPayoffMonth).toBe(2);
    expect(r.result.newInterest).toBe(101n);
    expect(r.result.monthsSaved).toBe(1);
    expect(r.result.interestSaved).toBe(52n);
    expect(r.baselinePayoffDate).toBe("2026-04-30");
    expect(r.newPayoffDate).toBe("2026-03-31");
  });

  it("needs an APR and a payment amount", async () => {
    const { ctx } = await makeUser();
    const loan = await insertAccount(ctx.householdId, { name: "Bare", type: "loan", openingBalance: -1000n });
    await expect(simulateExtraPayment(ctx, { accountId: loan.id })).rejects.toBeInstanceOf(ValidationError);
  });

  it("reports the card cycle", async () => {
    const { ctx } = await makeUser();
    const card = await insertAccount(ctx.householdId, {
      name: "Visa",
      type: "credit_card",
      statementDay: 10,
      dueDay: 25,
      creditLimit: 100000n,
    });
    await createTransaction(ctx, { accountId: card.id, date: "2026-03-05", amount: -3000n, payeeName: "A" });
    await createTransaction(ctx, { accountId: card.id, date: "2026-03-12", amount: -2000n, payeeName: "B" });
    const c = await creditCardCycle(ctx, { accountId: card.id, today: "2026-03-15" });
    expect(c.lastStatementDate).toBe("2026-03-10");
    expect(c.nextStatementDate).toBe("2026-04-10");
    expect(c.statementBalance).toBe(3000n);
    expect(c.currentCycleSpend).toBe(2000n);
    expect(c.balanceOwed).toBe(5000n);
    expect(c.utilizationBps).toBe(500);
    expect(c.nextDueDate).toBe("2026-03-25");
    expect(c.daysUntilDue).toBe(10);
  });
});

describe("debt plans", () => {
  it("runs through the service with a minimums-only comparison", async () => {
    const { ctx, loan } = await loanFixture();
    const plan = await createDebtPlan(ctx, { name: "Clear it", strategy: "avalanche", extraAmount: 5000n, accountIds: [loan.id] });
    const run = await runDebtPlan(ctx, { planId: plan.id, today: "2026-01-31" });
    expect(run.missing).toEqual([]);
    expect(run.result!.months).toBe(2);
    expect(run.result!.totalInterest).toBe(101n);
    expect(run.result!.baseline.months).toBe(3);
    expect(run.result!.baseline.totalInterest).toBe(153n);
    expect(run.result!.monthsSaved).toBe(1);
    expect(run.result!.interestSaved).toBe(52n);
    expect(run.debts[0]).toMatchObject({ payoffMonth: 2, payoffDate: "2026-03-31", baselinePayoffMonth: 3, totalInterest: 101n });
    expect(run.result!.totalBalances).toEqual([10000n, 100n, 0n]);

    // Inline override wins over the saved plan.
    const none = await runDebtPlan(ctx, { planId: plan.id, extraAmount: 0n, today: "2026-01-31" });
    expect(none.result!.months).toBe(3);
    expect(none.result!.monthsSaved).toBe(0);

    await updateDebtPlan(ctx, { id: plan.id, strategy: "custom" });
    expect((await runDebtPlan(ctx, { planId: plan.id })).strategy).toBe("custom");
    await deleteDebtPlan(ctx, { id: plan.id });
    await expect(runDebtPlan(ctx, { planId: plan.id })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lists debts that lack an APR or a minimum payment instead of guessing", async () => {
    const { ctx } = await makeUser();
    const card = await insertAccount(ctx.householdId, { name: "Mystery card", type: "credit_card", openingBalance: -5000n });
    const run = await runDebtPlan(ctx, { accountIds: [card.id] });
    expect(run.result).toBeNull();
    expect(run.missing).toEqual([{ accountId: card.id, name: "Mystery card", missing: ["apr", "minPayment"] }]);
  });

  it("derives a card minimum from percent plus interest", async () => {
    const { ctx } = await makeUser();
    const card = await insertAccount(ctx.householdId, {
      name: "Card",
      type: "credit_card",
      openingBalance: -100000n,
      apr: "12",
      minPaymentRule: "percent_plus_interest",
      minPaymentValue: "1",
    });
    const run = await runDebtPlan(ctx, { accountIds: [card.id] });
    // 1% of 100000 = 1000, plus first-month interest 1000
    expect(run.debts[0]!.minPayment).toBe(2000n);
    expect(run.debts[0]!.aprBps).toBe(1200);
  });
});

describe("forecast and scenarios", () => {
  async function forecastFixture() {
    const { ctx } = await makeUser();
    const bank = await insertAccount(ctx.householdId, { name: "Checking", type: "bank", openingBalance: 100000n });
    await db.insert(recurringTemplate).values({
      householdId: ctx.householdId,
      name: "Rent",
      type: "expense",
      frequency: "monthly",
      intervalCount: 1,
      dayOfMonth: 5,
      startDate: "2026-03-05",
      amount: -20000n,
      currency: "USD",
      accountId: bank.id,
    });
    return { ctx, bank };
  }

  it("projects balances from one recurring item", async () => {
    const { ctx } = await forecastFixture();
    const f = await baselineForecast(ctx, { horizonMonths: 3, today: "2026-03-01" });
    expect(f.startBalance).toBe(100000n);
    expect(f.result.days).toHaveLength(92);
    const at = (d: string) => f.result.days.find((x) => x.date === d)!.balance;
    expect(at("2026-03-04")).toBe(100000n);
    expect(at("2026-03-05")).toBe(80000n);
    expect(at("2026-04-05")).toBe(60000n);
    expect(f.result.days[91]!.balance).toBe(40000n); // three rent payments: 03-05, 04-05, 05-05
    expect(f.result.firstNegativeDate).toBeNull();
  });

  it("runs a scenario against the baseline without mutating data", async () => {
    const { ctx, bank } = await forecastFixture();
    const snap = async () => ({
      accounts: await db.select().from(account).where(eq(account.householdId, ctx.householdId)),
      templates: await db.select().from(recurringTemplate).where(eq(recurringTemplate.householdId, ctx.householdId)),
    });
    const before = await snap();
    const s = await createScenario(ctx, {
      name: "New car",
      horizonMonths: 3,
      adjustments: [{ type: "one_off", date: "2026-04-10", amount: -50000n, accountId: bank.id }],
    });
    const run = await runScenario(ctx, { id: s.id, options: { today: "2026-03-01" } });
    expect(run.baseline.endBalance).toBe(40000n);
    expect(run.scenario.endBalance).toBe(-10000n);
    expect(run.endDelta).toBe(-50000n);
    expect(run.baseline.firstNegativeDate).toBeNull();
    expect(run.scenario.firstNegativeDate).toBe("2026-05-05"); // 60000 - 50000 = 10000 on 04-10, then rent on 05-05 -> -10000
    expect(run.scenario.lowestBalance).toBe(-10000n);

    const again = await runScenario(ctx, { id: s.id, options: { today: "2026-03-01" } });
    expect(again.baseline.endBalance).toBe(run.baseline.endBalance);

    const after = await snap();
    expect(after).toEqual(before);
    expect((await getScenario(ctx, { id: s.id })).adjustments[0]).toMatchObject({ type: "one_off", amount: -50000n });
  });

  it("compares several scenarios and removes a recurring item", async () => {
    const { ctx } = await forecastFixture();
    const [tpl] = await db.select().from(recurringTemplate).where(eq(recurringTemplate.householdId, ctx.householdId));
    const cancel = await createScenario(ctx, { name: "Move out", horizonMonths: 3, adjustments: [{ type: "remove_recurring", sourceId: tpl!.id }] });
    const bonus = await createScenario(ctx, {
      name: "Bonus",
      horizonMonths: 3,
      adjustments: [{ type: "one_off", date: "2026-03-20", amount: 10000n, accountId: tpl!.accountId }],
    });
    const cmp = await compareScenarios(ctx, { ids: [cancel.id, bonus.id], options: { horizonMonths: 3, today: "2026-03-01" } });
    expect(cmp.baseline.endBalance).toBe(40000n);
    expect(cmp.scenarios.map((s) => [s.name, s.summary.endBalance, s.endDelta])).toEqual([
      ["Move out", 100000n, 60000n],
      ["Bonus", 50000n, 10000n],
    ]);
    const upd = await updateScenario(ctx, { id: bonus.id, name: "Bonus 2", adjustments: [] });
    expect(upd.name).toBe("Bonus 2");
    await deleteScenario(ctx, { id: bonus.id });
    await expect(getScenario(ctx, { id: bonus.id })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects malformed adjustments", async () => {
    const { ctx } = await makeUser();
    await expect(
      createScenario(ctx, { name: "Bad", adjustments: [{ type: "one_off", date: "soon", amount: 1n, accountId: "nope" }] as never }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("tenant isolation", () => {
  it("hides household A planning data from household B", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const inv = await insertAccount(a.ctx.householdId, { name: "Broker", type: "investment" });
    const loan = await insertAccount(a.ctx.householdId, { name: "Loan", type: "loan", openingBalance: -100n, apr: "5", loanPaymentAmount: 10n });
    const g = await createGoal(a.ctx, { name: "Mine", targetAmount: 1000n });
    const h = await createHolding(a.ctx, { accountId: inv.id, assetName: "Fund", quantity: "1" });
    const plan = await createDebtPlan(a.ctx, { name: "Plan", accountIds: [loan.id] });
    const sc = await createScenario(a.ctx, { name: "Scn" });

    expect(await listGoals(b.ctx, {})).toHaveLength(0);
    expect(await listHoldings(b.ctx, {})).toHaveLength(0);

    await expect(getGoal(b.ctx, { id: g.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateGoal(b.ctx, { id: g.id, name: "Stolen" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteGoal(b.ctx, { id: g.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(addContribution(b.ctx, { goalId: g.id, amount: 100n })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createGoal(b.ctx, { name: "Link", targetAmount: 1n, accountId: inv.id })).rejects.toBeInstanceOf(NotFoundError);

    await expect(addPricePoint(b.ctx, { holdingId: h.id, price: "1" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateHolding(b.ctx, { id: h.id, quantity: "9" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createHolding(b.ctx, { accountId: inv.id, assetName: "x", quantity: "1" })).rejects.toBeInstanceOf(NotFoundError);

    await expect(runDebtPlan(b.ctx, { planId: plan.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateDebtPlan(b.ctx, { id: plan.id, name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteDebtPlan(b.ctx, { id: plan.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createDebtPlan(b.ctx, { name: "x", accountIds: [loan.id] })).rejects.toBeInstanceOf(NotFoundError);

    await expect(getScenario(b.ctx, { id: sc.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(runScenario(b.ctx, { id: sc.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteScenario(b.ctx, { id: sc.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(compareScenarios(b.ctx, { ids: [sc.id] })).rejects.toBeInstanceOf(NotFoundError);

    await expect(simulateExtraPayment(b.ctx, { accountId: loan.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(creditCardCycle(b.ctx, { accountId: loan.id })).rejects.toBeInstanceOf(NotFoundError);

    // A's rows are untouched.
    const [still] = await db.select().from(goal).where(eq(goal.id, g.id));
    expect(still!.name).toBe("Mine");
    expect(still!.deletedAt).toBeNull();
    const [p] = await db.select().from(debtPlan).where(eq(debtPlan.id, plan.id));
    expect(p!.deletedAt).toBeNull();
    const [s] = await db.select().from(scenario).where(eq(scenario.id, sc.id));
    expect(s!.deletedAt).toBeNull();

    // B's net worth history never contains A's accounts.
    await rebuildSnapshots(a.ctx, { fromDate: "2026-01-01", toDate: "2026-01-01" });
    expect((await history(b.ctx, { from: "2026-01-01", to: "2026-01-01" })).points).toHaveLength(0);
  });
});
