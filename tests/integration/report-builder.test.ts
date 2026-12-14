import { vi } from "vitest";

// Agent permission matrix is not under test here.
vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category, payee, tag } from "@/db/schema/categorization";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import {
  createReportDefinition,
  deleteReportDefinition,
  getReportDefinition,
  listReportDefinitions,
  resolveRange,
  runSavedReport,
  savedReportWidgets,
} from "@/server/services/report-definitions";
import { categoryTrends, runReport } from "@/server/services/reports";
import { composeSummary } from "@/server/services/summaries";

async function mkAccount(ctx: Context) {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" }).returning();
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
async function mkTx(ctx: Context, o: { accountId: string; date: string; amount: bigint; categoryId?: string; payeeId?: string; tagId?: string }) {
  const [t] = await db
    .insert(transaction)
    .values({
      householdId: ctx.householdId,
      accountId: o.accountId,
      date: o.date,
      amount: o.amount,
      currency: "USD",
      amountBase: o.amount,
      type: o.amount < 0n ? "expense" : "income",
      status: "cleared",
      payeeId: o.payeeId,
    })
    .returning();
  await db.insert(transactionSplit).values({ householdId: ctx.householdId, transactionId: t!.id, categoryId: o.categoryId, amount: o.amount, amountBase: o.amount });
  if (o.tagId) await db.insert(transactionTag).values({ householdId: ctx.householdId, transactionId: t!.id, tagId: o.tagId });
  return t!;
}

const RANGE = { dateFrom: "2025-03-01", dateTo: "2025-03-31" };

async function fixture() {
  const { ctx } = await makeUser();
  const a = await mkAccount(ctx);
  const food = await mkCat(ctx, "Food");
  const groceries = await mkCat(ctx, "Groceries", food.id);
  const fun = await mkCat(ctx, "Fun");
  const shop = await mkPayee(ctx, "Corner Shop");
  const cinema = await mkPayee(ctx, "Cinema");
  const [tg] = await db.insert(tag).values({ householdId: ctx.householdId, name: "Weekend" }).returning();
  // Food (own + Groceries rolled up): 1000, 500, 300 = 1800, three transactions
  await mkTx(ctx, { accountId: a.id, date: "2025-03-05", amount: -1000n, categoryId: groceries.id, payeeId: shop.id });
  await mkTx(ctx, { accountId: a.id, date: "2025-03-06", amount: -500n, categoryId: groceries.id, payeeId: shop.id, tagId: tg!.id });
  await mkTx(ctx, { accountId: a.id, date: "2025-03-20", amount: -300n, categoryId: food.id, payeeId: shop.id });
  await mkTx(ctx, { accountId: a.id, date: "2025-03-21", amount: -2000n, categoryId: fun.id, payeeId: cinema.id, tagId: tg!.id });
  // previous period (February) and previous year (March 2024)
  await mkTx(ctx, { accountId: a.id, date: "2025-02-10", amount: -900n, categoryId: fun.id, payeeId: cinema.id });
  await mkTx(ctx, { accountId: a.id, date: "2024-03-10", amount: -700n, categoryId: fun.id, payeeId: cinema.id });
  await mkTx(ctx, { accountId: a.id, date: "2025-03-25", amount: 5000n, categoryId: fun.id });
  return { ctx, a, food, groceries, fun, shop, cinema, tag: tg! };
}

describe("report builder", () => {
  it("category dimension: sum, count, avg, median", async () => {
    const { ctx, food, fun } = await fixture();
    const r = await runReport(ctx, { ...RANGE, dimensions: ["category"], measures: ["sum", "count", "avg", "median"] });
    expect(r.rows.map((x) => x.keys[0]!.label)).toEqual(["Fun", "Food"]);
    const foodRow = r.rows.find((x) => x.keys[0]!.id === food.id)!;
    expect(foodRow.values).toEqual({ sum: "1800", count: "3", avg: "600", median: "500" });
    expect(r.rows.find((x) => x.keys[0]!.id === fun.id)!.values.sum).toBe("2000");
    expect(r.totals).toMatchObject({ sum: "3800", count: "4" });
  });

  it("subcategory, payee, tag, account dimensions", async () => {
    const { ctx, groceries, shop, tag: tg, a } = await fixture();
    const sub = await runReport(ctx, { ...RANGE, dimensions: ["subcategory"] });
    expect(sub.rows.find((x) => x.keys[0]!.id === groceries.id)!.values.sum).toBe("1500");
    const py = await runReport(ctx, { ...RANGE, dimensions: ["payee"], measures: ["count"] });
    expect(py.rows.find((x) => x.keys[0]!.id === shop.id)!.values.count).toBe("3");
    const tags = await runReport(ctx, { ...RANGE, dimensions: ["tag"] });
    expect(tags.rows.find((x) => x.keys[0]!.id === tg.id)!.values.sum).toBe("2500");
    expect(tags.rows.find((x) => x.keys[0]!.label === "Untagged")!.values.sum).toBe("1300");
    const acct = await runReport(ctx, { ...RANGE, dimensions: ["account"] });
    expect(acct.rows).toHaveLength(1);
    expect(acct.rows[0]!.keys[0]!.id).toBe(a.id);
  });

  it("filters: category roll-up, tag, amount range; income flow", async () => {
    const { ctx, food, tag: tg } = await fixture();
    const f1 = await runReport(ctx, { ...RANGE, filters: { categoryIds: [food.id] } });
    expect(f1.totals.sum).toBe("1800");
    const f2 = await runReport(ctx, { ...RANGE, filters: { tagIds: [tg.id] } });
    expect(f2.totals.sum).toBe("2500");
    expect(f2.totals.count).toBeUndefined();
    const f3 = await runReport(ctx, { ...RANGE, filters: { amountMin: "600" } });
    expect(f3.totals.sum).toBe("3000");
    const inc = await runReport(ctx, { ...RANGE, flow: "income" });
    expect(inc.totals.sum).toBe("5000");
  });

  it("time bucket with previous-period and year-over-year comparison", async () => {
    const { ctx } = await fixture();
    const prev = await runReport(ctx, { dateFrom: "2025-03-01", dateTo: "2025-03-31", dimensions: ["month"], comparison: "previous_period" });
    expect(prev.previousRange).toEqual({ from: "2025-01-29", to: "2025-02-28" });
    expect(prev.rows[0]!.values.sum).toBe("3800");
    expect(prev.previousTotals!.sum).toBe("900");

    const yoy = await runReport(ctx, { dateFrom: "2025-03-01", dateTo: "2025-03-31", dimensions: ["month"], comparison: "year_over_year" });
    expect(yoy.previousRange).toEqual({ from: "2024-03-01", to: "2024-03-31" });
    expect(yoy.rows).toHaveLength(1);
    expect(yoy.rows[0]!.keys[0]!.id).toBe("2025-03-01");
    expect(yoy.rows[0]!.values.sum).toBe("3800");
    expect(yoy.rows[0]!.previous!.sum).toBe("700");

    // dimension rows only present previously still show up, with a zero current value
    const cat = await runReport(ctx, { dateFrom: "2025-03-01", dateTo: "2025-03-31", dimensions: ["category"], comparison: "year_over_year" });
    expect(cat.rows.find((x) => x.keys[0]!.label === "Fun")!.previous!.sum).toBe("700");
    expect(cat.rows.find((x) => x.keys[0]!.label === "Food")!.previous!.sum).toBe("0");
  });

  it("lone day dimension fills empty days; two dimensions combine", async () => {
    const { ctx } = await fixture();
    const days = await runReport(ctx, { ...RANGE, dimensions: ["day"] });
    expect(days.rows).toHaveLength(31);
    expect(days.rows.find((x) => x.keys[0]!.id === "2025-03-05")!.values.sum).toBe("1000");
    expect(days.rows.find((x) => x.keys[0]!.id === "2025-03-07")!.values.sum).toBe("0");
    const two = await runReport(ctx, { ...RANGE, dimensions: ["category", "month"] });
    expect(two.rows.every((x) => x.keys.length === 2)).toBe(true);
    expect(two.rows).toHaveLength(2);
  });

  it("whitelist: unknown dimension, measure, or injection attempt is rejected", async () => {
    const { ctx } = await makeUser();
    await expect(runReport(ctx, { ...RANGE, dimensions: ["password" as never] })).rejects.toBeInstanceOf(ValidationError);
    await expect(runReport(ctx, { ...RANGE, dimensions: ["category; drop table transaction;--" as never] })).rejects.toBeInstanceOf(ValidationError);
    await expect(runReport(ctx, { ...RANGE, measures: ["max" as never] })).rejects.toBeInstanceOf(ValidationError);
    await expect(runReport(ctx, { ...RANGE, filters: { amountMin: "1; select 1" } })).rejects.toBeInstanceOf(ValidationError);
    await expect(runReport(ctx, { ...RANGE, dimensions: ["day", "month"] })).rejects.toBeInstanceOf(ValidationError);
    await expect(runReport(ctx, { dateFrom: "2025-04-01", dateTo: "2025-03-01" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("tenant isolation: another household sees nothing and cannot touch saved reports", async () => {
    const { ctx, food } = await fixture();
    const { ctx: other } = await makeUser();
    const r = await runReport(other, { ...RANGE, dimensions: ["category"] });
    expect(r.rows).toHaveLength(0);
    expect(r.totals.sum).toBe("0");
    // foreign ids in filters match nothing rather than leaking
    const f = await runReport(other, { ...RANGE, filters: { categoryIds: [food.id] } });
    expect(f.totals.sum).toBe("0");

    const saved = await createReportDefinition(ctx, { name: "Mine", chartType: "bar", definition: { dimensions: ["category"], range: "last_12m" } });
    await expect(getReportDefinition(other, { id: saved.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteReportDefinition(other, { id: saved.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listReportDefinitions(other, {})).toHaveLength(0);
    expect(await listReportDefinitions(ctx, {})).toHaveLength(1);
  });

  it("saved reports: create, run with relative range, widgets, delete", async () => {
    const { ctx } = await fixture();
    const saved = await createReportDefinition(ctx, {
      name: "Spend by category",
      chartType: "donut",
      definition: { dimensions: ["category"], measures: ["sum"], range: "custom", dateFrom: RANGE.dateFrom, dateTo: RANGE.dateTo },
    });
    const { result } = await runSavedReport(ctx, saved.id);
    expect(result.totals.sum).toBe("3800");
    expect(await savedReportWidgets(ctx)).toEqual([{ id: saved.id, widgetType: `saved-report:${saved.id}`, name: "Spend by category", chartType: "donut" }]);
    await expect(createReportDefinition(ctx, { name: "Bad", chartType: "bar", definition: { range: "custom" } })).rejects.toBeInstanceOf(ValidationError);
    await deleteReportDefinition(ctx, { id: saved.id });
    await expect(runSavedReport(ctx, saved.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("resolveRange gives inclusive dates in the household timezone", () => {
    const now = new Date("2025-03-15T12:00:00Z");
    expect(resolveRange({ range: "last_30d" }, "UTC", 1, now)).toEqual({ from: "2025-02-14", to: "2025-03-15" });
    expect(resolveRange({ range: "last_month" }, "UTC", 1, now)).toEqual({ from: "2025-02-01", to: "2025-02-28" });
    expect(resolveRange({ range: "ytd" }, "UTC", 1, now)).toEqual({ from: "2025-01-01", to: "2025-03-15" });
    expect(resolveRange({ range: "last_12m" }, "UTC", 1, now)).toEqual({ from: "2024-04-01", to: "2025-03-15" });
  });

  it("categoryTrends: top-level roll-up, zero-filled buckets, explicit picks", async () => {
    const { ctx, food } = await fixture();
    const t = await categoryTrends(ctx, { from: "2025-02-01", to: "2025-03-31", granularity: "month" });
    expect(t.buckets).toEqual(["2025-02-01", "2025-03-01"]);
    const foodSeries = t.series.find((s) => s.categoryId === food.id)!;
    expect(foodSeries.values).toEqual(["0", "1800"]);
    const only = await categoryTrends(ctx, { categoryIds: [food.id], from: "2025-02-01", to: "2025-03-31", granularity: "month" });
    expect(only.series).toHaveLength(1);
    const { ctx: other } = await makeUser();
    expect((await categoryTrends(other, { categoryIds: [food.id], from: "2025-02-01", to: "2025-03-31" })).series).toHaveLength(0);
  });

  it("composeSummary builds text and a stable dedupe key", async () => {
    const { ctx } = await fixture();
    const s = await composeSummary(ctx, "monthly", new Date("2025-04-01T08:00:00Z"));
    expect(s.event).toBe("scheduled_report");
    expect(s.period).toEqual({ from: "2025-03-01", to: "2025-03-31" });
    expect(s.body).toContain("$38.00");
    expect(s.body).toContain("bills due");
    expect(s.dedupeKey).toBe("monthly:2025-03-01");
    const w = await composeSummary(ctx, "weekly", new Date("2025-03-24T08:00:00Z"));
    expect(w.event).toBe("weekly_insights");
    expect(w.period).toEqual({ from: "2025-03-17", to: "2025-03-23" });
  });
});
