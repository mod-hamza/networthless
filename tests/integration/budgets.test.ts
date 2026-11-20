import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { budgetPeriodSnapshot } from "@/db/schema/budgets";
import { changeRecord } from "@/db/schema/audit";
import { category } from "@/db/schema/categorization";
import { project } from "@/db/schema/shared";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import {
  archiveBudget,
  createBudget,
  getBudgetStatus,
  invalidateBudgetSnapshots,
  listBudgets,
  moveMoney,
  recalculateBudget,
  removeBudgetCategory,
  reverseMove,
  setAllocation,
  setBudgetCategory,
  suggestAllocations,
  updateBudget,
} from "@/server/services/budgets";

type Fx = { ctx: Context; accountId: string };

async function fixture(): Promise<Fx> {
  const { ctx } = await makeUser();
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" }).returning();
  return { ctx, accountId: a!.id };
}

async function cat(fx: Fx, name: string) {
  const [c] = await db.insert(category).values({ householdId: fx.ctx.householdId, name }).returning();
  return c!.id;
}

type TxOpts = {
  type?: "expense" | "income" | "transfer";
  status?: "draft" | "pending" | "cleared";
  deleted?: boolean;
  currency?: string;
  base?: bigint;
  projectId?: string;
  excludeFromBudget?: boolean;
  /** several splits: amounts are signed like `amount` */
  splits?: bigint[];
};

/** `amount` signed: negative = spend. */
async function addTx(fx: Fx, date: string, categoryId: string | null, amount: bigint, o: TxOpts = {}) {
  const [t] = await db
    .insert(transaction)
    .values({
      householdId: fx.ctx.householdId,
      accountId: fx.accountId,
      date,
      amount,
      currency: o.currency ?? "USD",
      amountBase: o.base ?? amount,
      type: o.type ?? (amount < 0n ? "expense" : "income"),
      status: o.status ?? "cleared",
      deletedAt: o.deleted ? new Date() : null,
    })
    .returning();
  for (const s of o.splits ?? [amount]) {
    await db.insert(transactionSplit).values({
      householdId: fx.ctx.householdId,
      transactionId: t!.id,
      categoryId,
      amount: s,
      projectId: o.projectId ?? null,
      excludeFromBudget: o.excludeFromBudget ?? false,
    });
  }
  return t!;
}

const spend = (fx: Fx, date: string, c: string, amount: number, o: TxOpts = {}) => addTx(fx, date, c, -BigInt(amount), o);

async function status(fx: Fx, budgetId: string, periodStart: string) {
  return getBudgetStatus(fx.ctx, { budgetId, periodStart });
}
const line = (s: Awaited<ReturnType<typeof status>>, categoryId: string) => s.categories.find((c) => c.categoryId === categoryId)!;

async function monthlyBudget(fx: Fx, method: "limits" | "envelope" | "tracking" = "limits") {
  return createBudget(fx.ctx, { name: "Monthly", method, periodType: "monthly" });
}

describe("limits budget across 3 months, every rollover mode", () => {
  async function build() {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const groceries = await cat(fx, "Groceries"); // reset
    const dining = await cat(fx, "Dining"); // carry_surplus
    const fun = await cat(fx, "Fun"); // carry_both
    const gas = await cat(fx, "Gas"); // carry_surplus, overspend first
    for (const [c, m] of [
      [groceries, "reset"],
      [dining, "carry_surplus"],
      [fun, "carry_both"],
      [gas, "carry_surplus"],
    ] as const) {
      await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c, rolloverMode: m });
      for (const p of ["2026-01-01", "2026-02-01", "2026-03-01"]) {
        await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: p, amount: 10000n });
      }
    }
    // Jan
    await spend(fx, "2026-01-05", groceries, 12000);
    await spend(fx, "2026-01-06", dining, 7000);
    await spend(fx, "2026-01-31", fun, 13000);
    await spend(fx, "2026-01-15", gas, 14000);
    // Feb
    await spend(fx, "2026-02-01", groceries, 5000);
    await spend(fx, "2026-02-28", dining, 4000);
    await spend(fx, "2026-02-10", fun, 5000);
    await spend(fx, "2026-02-10", gas, 1000);
    // Mar
    await spend(fx, "2026-03-01", groceries, 3000);
    await spend(fx, "2026-03-31", dining, 12000);
    await spend(fx, "2026-03-15", fun, 9000);
    return { fx, b, groceries, dining, fun, gas };
  }

  it("hand-computed available per period", async () => {
    const { fx, b, groceries, dining, fun, gas } = await build();

    const jan = await status(fx, b.id, "2026-01-01");
    expect(line(jan, groceries).available).toBe(-2000n);
    expect(line(jan, dining).available).toBe(3000n);
    expect(line(jan, fun).available).toBe(-3000n);
    expect(line(jan, gas).available).toBe(-4000n);
    expect(line(jan, groceries).pct).toBe(120);

    const feb = await status(fx, b.id, "2026-02-01");
    expect(line(feb, groceries)).toMatchObject({ carriedIn: 0n, available: 5000n }); // reset: deficit forgotten
    expect(line(feb, dining)).toMatchObject({ carriedIn: 3000n, available: 9000n }); // surplus carried
    expect(line(feb, fun)).toMatchObject({ carriedIn: -3000n, available: 2000n }); // deficit carried
    expect(line(feb, gas)).toMatchObject({ carriedIn: 0n, available: 9000n }); // carry_surplus drops deficit

    const mar = await status(fx, b.id, "2026-03-01");
    expect(line(mar, groceries).available).toBe(7000n);
    expect(line(mar, dining)).toMatchObject({ carriedIn: 9000n, spent: 12000n, available: 7000n });
    expect(line(mar, fun)).toMatchObject({ carriedIn: 2000n, available: 3000n });
    expect(line(mar, gas)).toMatchObject({ carriedIn: 9000n, spent: 0n, available: 19000n });
    expect(mar.periods.map((p) => p.start)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
    expect(mar.overall).toMatchObject({ allocated: 40000n, spent: 24000n, available: 36000n });
    expect(mar.unassigned).toBeNull();
  });

  it("snapshots are cached, backdated tx + invalidate changes carry, recalculate rebuilds", async () => {
    const { fx, b, fun } = await build();
    await status(fx, b.id, "2026-03-01");
    const snaps = await db.select().from(budgetPeriodSnapshot).where(eq(budgetPeriodSnapshot.householdId, fx.ctx.householdId));
    expect(snaps).toHaveLength(12);

    // direct insert, no invalidation: cache still serves old numbers
    await spend(fx, "2026-01-20", fun, 3000);
    expect(line(await status(fx, b.id, "2026-03-01"), fun).available).toBe(3000n);

    // transactions service would do this on write; Feb-dated change keeps Jan snapshots
    await db.transaction((tx) => invalidateBudgetSnapshots(tx, fx.ctx.householdId, "2026-02-15"));
    const left = await db.select().from(budgetPeriodSnapshot).where(eq(budgetPeriodSnapshot.householdId, fx.ctx.householdId));
    expect(left.map((s) => s.periodStart).every((p) => p === "2026-01-01")).toBe(true);

    // Jan fun: 10000-16000 = -6000; Feb 10000-6000-5000 = -1000; Mar -1000+10000-9000 = 0
    await db.transaction((tx) => invalidateBudgetSnapshots(tx, fx.ctx.householdId, "2026-01-20"));
    expect(await db.select().from(budgetPeriodSnapshot).where(eq(budgetPeriodSnapshot.householdId, fx.ctx.householdId))).toHaveLength(0);
    const jan = await status(fx, b.id, "2026-01-01");
    expect(line(jan, fun).available).toBe(-6000n);
    const mar = await status(fx, b.id, "2026-03-01");
    expect(line(mar, fun)).toMatchObject({ carriedIn: -1000n, available: 0n });

    // second backdated insert + admin recalc
    await spend(fx, "2026-01-21", fun, 1000);
    const re = await recalculateBudget(fx.ctx, { budgetId: b.id, periodStart: "2026-03-01" });
    // Jan -7000, Feb -2000, Mar -1000
    expect(line(re, fun)).toMatchObject({ carriedIn: -2000n, available: -1000n });
    expect(line(await status(fx, b.id, "2026-03-01"), fun).available).toBe(-1000n);
  });

  it("recalculate needs owner/admin", async () => {
    const { fx, b } = await build();
    await expect(recalculateBudget({ ...fx.ctx, role: "member" }, { budgetId: b.id })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("moves", () => {
  it("move between categories, from/to Unassigned, then reverse", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const a = await cat(fx, "A");
    const c = await cat(fx, "C");
    for (const x of [a, c]) {
      await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: x });
      await setAllocation(fx.ctx, { budgetId: b.id, categoryId: x, periodStart: "2026-03-01", amount: 10000n });
    }
    await spend(fx, "2026-03-05", a, 2000);

    const m1 = await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-03-14", fromCategoryId: a, toCategoryId: c, amount: 1000n, reason: "top up" });
    const m2 = await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-03-01", fromCategoryId: null, toCategoryId: a, amount: 500n });
    let s = await status(fx, b.id, "2026-03-01");
    expect(line(s, a)).toMatchObject({ movesIn: 500n, movesOut: 1000n, available: 10000n - 2000n + 500n - 1000n });
    expect(line(s, c)).toMatchObject({ movesIn: 1000n, available: 11000n });

    await reverseMove(fx.ctx, { moveId: m1.id });
    s = await status(fx, b.id, "2026-03-01");
    expect(line(s, a)).toMatchObject({ movesOut: 0n, available: 8500n });
    expect(line(s, c).available).toBe(10000n);

    await expect(reverseMove(fx.ctx, { moveId: m1.id })).rejects.toThrow(/already reversed/);
    await reverseMove(fx.ctx, { moveId: m2.id });
    expect(line(await status(fx, b.id, "2026-03-01"), a).available).toBe(8000n);

    const recs = await db.select().from(changeRecord).where(eq(changeRecord.entity, "budget_move"));
    expect(recs.filter((r) => r.householdId === fx.ctx.householdId).map((r) => r.op).sort()).toEqual(["create", "create", "delete", "delete"]);
  });
});

describe("envelope", () => {
  it("unassigned = income - allocations, zero after moving the rest", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx, "envelope");
    const rent = await cat(fx, "Rent");
    const food = await cat(fx, "Food");
    for (const x of [rent, food]) await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: x });
    await addTx(fx, "2026-03-01", null, 10000n, { type: "income" });
    expect((await status(fx, b.id, "2026-03-01")).unassigned).toBe(10000n);

    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: rent, periodStart: "2026-03-01", amount: 6000n });
    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: food, periodStart: "2026-03-01", amount: 3000n });
    expect((await status(fx, b.id, "2026-03-01")).unassigned).toBe(1000n);

    await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-03-01", toCategoryId: food, amount: 1000n });
    const s = await status(fx, b.id, "2026-03-01");
    expect(s.unassigned).toBe(0n);
    expect(s.income).toBe(10000n);
    expect(line(s, food).available).toBe(4000n);
  });
});

describe("custom_day periods (anchor 25)", () => {
  it("periods run 25th to 24th and normalise allocation dates", async () => {
    const fx = await fixture();
    const b = await createBudget(fx.ctx, { name: "Payday", method: "limits", periodType: "custom_day", periodAnchor: "2026-01-25" });
    expect(b.periodAnchorDay).toBe(25);
    const c = await cat(fx, "Misc");
    await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c, rolloverMode: "carry_surplus" });
    const al = await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: "2026-02-10", amount: 10000n });
    expect(al.periodStart).toBe("2026-01-25");
    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: "2026-02-25", amount: 10000n });
    await spend(fx, "2026-02-24", c, 3000); // period 1
    await spend(fx, "2026-02-25", c, 2000); // period 2

    const s = await status(fx, b.id, "2026-03-10");
    expect(s.period).toEqual({ start: "2026-02-25", end: "2026-03-24" });
    expect(s.periods.map((p) => [p.start, p.end])).toEqual([
      ["2026-01-25", "2026-02-24"],
      ["2026-02-25", "2026-03-24"],
    ]);
    expect(line(s, c)).toMatchObject({ carriedIn: 7000n, spent: 2000n, available: 15000n });
  });
});

describe("spend rules", () => {
  it("filters status/type/deleted/exclusions, nets refunds, honours project exclusion", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const food = await cat(fx, "Food");
    await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: food });
    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: food, periodStart: "2026-03-01", amount: 20000n });
    const [excl] = await db.insert(project).values({ householdId: fx.ctx.householdId, name: "Trip", excludeFromBudgets: true }).returning();
    const [incl] = await db.insert(project).values({ householdId: fx.ctx.householdId, name: "Home" }).returning();

    await spend(fx, "2026-03-02", food, 5000); // counts
    await spend(fx, "2026-03-03", food, 1000, { status: "pending" }); // counts
    await spend(fx, "2026-03-03", food, 700, { status: "draft" }); // no
    await spend(fx, "2026-03-04", food, 700, { deleted: true }); // no
    await spend(fx, "2026-03-05", food, 700, { type: "transfer" }); // no
    await spend(fx, "2026-03-06", food, 700, { excludeFromBudget: true }); // no
    await spend(fx, "2026-03-07", food, 700, { projectId: excl!.id }); // no
    await spend(fx, "2026-03-08", food, 400, { projectId: incl!.id }); // counts
    await spend(fx, "2026-04-01", food, 700); // other period
    await addTx(fx, "2026-03-09", food, 1500n, { type: "income" }); // refund nets

    const s = await status(fx, b.id, "2026-03-01");
    // 5000 + 1000 + 400 - 1500
    expect(line(s, food)).toMatchObject({ spent: 4900n, available: 15100n });
  });

  it("converts via amount_base proportion with half-even rounding", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const c = await cat(fx, "Travel");
    await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c });
    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: "2026-03-01", amount: 5000n });
    await addTx(fx, "2026-03-02", c, -1000n, { currency: "EUR", base: -1100n }); // 1100
    // 4 EUR = 10 USD cents base; splits 1 and 3: 2.5 -> 2, 7.5 -> 8
    await addTx(fx, "2026-03-03", c, -4n, { currency: "EUR", base: -10n, splits: [-1n, -3n] });
    await spend(fx, "2026-03-04", c, 100); // same currency, untouched
    expect(line(await status(fx, b.id, "2026-03-01"), c).spent).toBe(1210n);
  });
});

describe("sinking funds and suggestions", () => {
  it("suggests monthly contribution; sinking forces carry_surplus", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const c = await cat(fx, "Vacation");
    const bc = await setBudgetCategory(fx.ctx, {
      budgetId: b.id,
      categoryId: c,
      rolloverMode: "reset",
      isSinking: true,
      sinkingTargetAmount: 120000n,
      sinkingTargetDate: "2026-12-31",
    });
    expect(bc.rolloverMode).toBe("carry_surplus");
    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: "2026-01-01", amount: 20000n });
    const s = await status(fx, b.id, "2026-07-01");
    const l = line(s, c);
    expect(l.carriedIn).toBe(20000n);
    // Jul..Dec = 6 periods; ceil(100000 / 6) = 16667
    expect(l.sinking).toMatchObject({ saved: 20000n, periodsRemaining: 6, suggested: 16667n });
    await expect(setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: await cat(fx, "X"), isSinking: true })).rejects.toThrow(/target/);
  });

  it("trailing average over 3 months", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    const a = await cat(fx, "A");
    const z = await cat(fx, "Z");
    for (const x of [a, z]) await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: x });
    await spend(fx, "2026-01-10", a, 3000);
    await spend(fx, "2026-02-10", a, 6000);
    await spend(fx, "2026-03-31", a, 3000);
    await spend(fx, "2026-04-02", a, 99999); // current period, excluded
    await spend(fx, "2025-12-31", a, 99999); // before window
    await spend(fx, "2026-02-01", z, 4);
    const r = await suggestAllocations(fx.ctx, { budgetId: b.id, months: 3, asOf: "2026-04-10" });
    expect(r.find((x) => x.categoryId === a)).toMatchObject({ total: 12000n, suggested: 4000n });
    expect(r.find((x) => x.categoryId === z)!.suggested).toBe(1n); // 4/3 = 1.33
  });
});

describe("budget CRUD + audit", () => {
  it("create defaults currency, validates period fields, archives, restores removed category", async () => {
    const fx = await fixture();
    const b = await monthlyBudget(fx);
    expect(b.currency).toBe("USD");
    await expect(createBudget(fx.ctx, { name: "x", method: "limits", periodType: "biweekly" })).rejects.toThrow(/anchor/);
    await expect(createBudget(fx.ctx, { name: "x", method: "limits", periodType: "custom_range", periodAnchor: "2026-05-01" })).rejects.toThrow(/start and end/);

    const c = await cat(fx, "Food");
    const bc = await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c, rolloverMode: "carry_both" });
    await removeBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c });
    expect((await status(fx, b.id, "2026-03-01")).categories).toHaveLength(0);
    const again = await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: c });
    expect(again.id).toBe(bc.id);
    expect(again.deletedAt).toBeNull();

    await setAllocation(fx.ctx, { budgetId: b.id, categoryId: c, periodStart: "2026-03-01", amount: 1n });
    await expect(updateBudget(fx.ctx, { budgetId: b.id, periodType: "weekly" })).rejects.toThrow(/cannot change/);
    const up = await updateBudget(fx.ctx, { budgetId: b.id, name: "Renamed", isDefault: true });
    expect(up).toMatchObject({ name: "Renamed", isDefault: true });

    await archiveBudget(fx.ctx, { budgetId: b.id });
    expect(await listBudgets(fx.ctx, {})).toHaveLength(0);
    expect(await listBudgets(fx.ctx, { includeArchived: true })).toHaveLength(1);

    const recs = await db.select().from(changeRecord).where(eq(changeRecord.entityId, b.id));
    expect(recs.map((r) => r.op)).toEqual(expect.arrayContaining(["create", "update"]));
  });

  it("weekly and custom_range periods", async () => {
    const fx = await fixture();
    const w = await createBudget(fx.ctx, { name: "Weekly", method: "limits", periodType: "weekly", periodAnchor: "2026-03-02" }); // Monday
    const c = await cat(fx, "Coffee");
    await setBudgetCategory(fx.ctx, { budgetId: w.id, categoryId: c });
    await setAllocation(fx.ctx, { budgetId: w.id, categoryId: c, periodStart: "2026-03-04", amount: 1000n });
    await spend(fx, "2026-03-08", c, 400);
    await spend(fx, "2026-03-09", c, 300);
    const s = await status(fx, w.id, "2026-03-03");
    expect(s.period).toEqual({ start: "2026-03-02", end: "2026-03-08" });
    expect(line(s, c).spent).toBe(400n);

    const r = await createBudget(fx.ctx, { name: "Trip", method: "tracking", periodType: "custom_range", periodAnchor: "2026-05-01", rangeEnd: "2026-05-10" });
    await setBudgetCategory(fx.ctx, { budgetId: r.id, categoryId: c });
    await spend(fx, "2026-05-03", c, 250);
    await spend(fx, "2026-05-11", c, 999);
    const rs = await status(fx, r.id, "2026-05-05");
    expect(rs.period).toEqual({ start: "2026-05-01", end: "2026-05-10" });
    expect(line(rs, c).spent).toBe(250n);
  });
});

describe("tenant isolation", () => {
  it("household B cannot read or change household A budgets", async () => {
    const a = await fixture();
    const b = await fixture();
    const bud = await monthlyBudget(a);
    const c = await cat(a, "Food");
    await setBudgetCategory(a.ctx, { budgetId: bud.id, categoryId: c });
    const mv = await moveMoney(a.ctx, { budgetId: bud.id, periodStart: "2026-03-01", toCategoryId: c, amount: 100n });
    const bOwn = await monthlyBudget(b);

    expect(await listBudgets(b.ctx, {})).toHaveLength(1);
    await expect(getBudgetStatus(b.ctx, { budgetId: bud.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateBudget(b.ctx, { budgetId: bud.id, name: "hax" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveBudget(b.ctx, { budgetId: bud.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setBudgetCategory(b.ctx, { budgetId: bud.id, categoryId: c })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setBudgetCategory(b.ctx, { budgetId: bOwn.id, categoryId: c })).rejects.toBeInstanceOf(NotFoundError); // A's category
    await expect(setAllocation(b.ctx, { budgetId: bud.id, categoryId: c, periodStart: "2026-03-01", amount: 1n })).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeBudgetCategory(b.ctx, { budgetId: bud.id, categoryId: c })).rejects.toBeInstanceOf(NotFoundError);
    await expect(moveMoney(b.ctx, { budgetId: bud.id, periodStart: "2026-03-01", toCategoryId: c, amount: 1n })).rejects.toBeInstanceOf(NotFoundError);
    await expect(reverseMove(b.ctx, { moveId: mv.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(suggestAllocations(b.ctx, { budgetId: bud.id, months: 3 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(recalculateBudget(b.ctx, { budgetId: bud.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await listBudgets(a.ctx, {}))[0]!.name).toBe("Monthly");
  });
});
