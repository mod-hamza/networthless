import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { categorizationFeedback, category, duplicateCandidate, tag } from "@/db/schema/categorization";
import { project } from "@/db/schema/shared";
import type { Context } from "@/server/context";
import { createBudget, listBudgetMoves, moveMoney, reverseMove, setAllocation, setBudgetCategory } from "@/server/services/budgets";
import { createRule } from "@/server/services/rules";
import { mergeCategories } from "@/server/services/categories";
import { recordCorrection } from "@/server/services/categorize";
import { confirmDraft, createTransaction, getTransaction, updateTransaction } from "@/server/services/transactions";
import { ConflictError } from "@/server/errors";
import { createAccount } from "@/server/services/accounts";
import { updateHousehold } from "@/server/services/household";

async function fixture() {
  const { ctx } = await makeUser();
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" }).returning();
  return { ctx, accountId: a!.id };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

async function cat(ctx: Context, name: string) {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name }).returning();
  return c!.id;
}

const spend = (fx: Fx, payeeName: string, o: { amount?: bigint; date?: string; categoryId?: string | null; tagNames?: string[]; projectId?: string } = {}) =>
  createTransaction(fx.ctx, {
    accountId: fx.accountId,
    date: o.date ?? "2026-03-05",
    amount: -(o.amount ?? 1500n),
    payeeName,
    rawPayee: payeeName.toUpperCase(),
    ...(o.categoryId !== undefined ? { categoryId: o.categoryId } : {}),
    ...(o.tagNames ? { tagNames: o.tagNames } : {}),
    ...(o.projectId ? { projectId: o.projectId } : {}),
  });

describe("createTransaction integration", () => {
  it("auto-categorizes via rules and stores source + confidence", async () => {
    const fx = await fixture();
    const food = await cat(fx.ctx, "Food");
    await createRule(fx.ctx, {
      name: "Market",
      conditions: { all: [{ field: "payee", op: "contains", value: "market" }] },
      actions: [{ type: "set_category", value: food }],
    });
    const t = await spend(fx, "Corner Market");
    expect(t.splits[0]!.categoryId).toBe(food);
    expect(t.categorizationSource).toBe("rule");
    expect(t.categorizationConfidence).toBe(1);

    const explicit = await cat(fx.ctx, "Other");
    const m = await spend(fx, "Corner Market", { categoryId: explicit });
    expect(m.splits[0]!.categoryId).toBe(explicit);
    expect(m.categorizationSource).toBe("manual");

    const none = await spend(fx, "Nowhere", { categoryId: null });
    expect(none.splits[0]!.categoryId).toBeNull();
    expect(none.categorizationSource).toBeNull();
  });

  it("creates and reuses tags by name", async () => {
    const fx = await fixture();
    const t1 = await spend(fx, "Cafe", { tagNames: ["#trip", "Work", "trip"] });
    expect(t1.tags.map((x) => x.name).sort()).toEqual(["Work", "trip"]);
    const t2 = await spend(fx, "Cafe", { tagNames: ["TRIP"] });
    expect(t2.tags).toHaveLength(1);
    const rows = await db.select().from(tag).where(eq(tag.householdId, fx.ctx.householdId));
    expect(rows).toHaveLength(2);
  });

  it("flags a duplicate on create and again on confirmDraft", async () => {
    const fx = await fixture();
    await spend(fx, "Coffee Shop", { amount: 450n });
    const second = await spend(fx, "Coffee Shop", { amount: 450n });
    const cands = await db.select().from(duplicateCandidate).where(eq(duplicateCandidate.householdId, fx.ctx.householdId));
    expect(cands.length).toBe(1);

    const draft = await createTransaction(fx.ctx, {
      accountId: fx.accountId,
      date: "2026-03-05",
      amount: -450n,
      payeeName: "Coffee Shop",
      status: "draft",
    });
    await confirmDraft(fx.ctx, { id: draft.id });
    const after = await db.select().from(duplicateCandidate).where(eq(duplicateCandidate.householdId, fx.ctx.householdId));
    expect(after.length).toBeGreaterThan(1);
    expect(second.id).toBeTruthy();
  });

  it("splits in an exclude_from_budgets project are excluded from budgets", async () => {
    const fx = await fixture();
    const [p] = await db.insert(project).values({ householdId: fx.ctx.householdId, name: "Reno", excludeFromBudgets: true }).returning();
    const [q] = await db.insert(project).values({ householdId: fx.ctx.householdId, name: "Normal" }).returning();
    const t = await spend(fx, "Hardware", { projectId: p!.id });
    expect(t.splits[0]!.excludeFromBudget).toBe(true);
    const n = await spend(fx, "Hardware", { projectId: q!.id });
    expect(n.splits[0]!.excludeFromBudget).toBe(false);
    const moved = await updateTransaction(fx.ctx, { id: n.id, projectId: p!.id });
    expect(moved.splits[0]!.excludeFromBudget).toBe(true);
  });
});

describe("updateTransaction category correction", () => {
  it("records feedback, marks manual and suggests a rule on the 3rd correction", async () => {
    const fx = await fixture();
    const a = await cat(fx.ctx, "A");
    const b = await cat(fx.ctx, "B");
    const flags: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await spend(fx, "Kiosk", { categoryId: null });
      const r = await updateTransaction(fx.ctx, { id: t.id, categoryId: a });
      flags.push(r.suggestRule);
      expect((await getTransaction(fx.ctx, { id: t.id })).categorizationSource).toBe("manual");
    }
    expect(flags).toEqual([false, false, true]);

    // same category again: no change, no extra count, no suggestion
    const t = await spend(fx, "Kiosk", { categoryId: a });
    expect((await updateTransaction(fx.ctx, { id: t.id, categoryId: a })).suggestRule).toBe(false);

    // single-split path (what the detail sheet sends) also counts
    const s = await spend(fx, "Other Kiosk", { categoryId: null });
    const r = await updateTransaction(fx.ctx, { id: s.id, splits: [{ categoryId: b, amount: -1500n }] });
    expect(r.suggestRule).toBe(false);
    const fb = await db
      .select()
      .from(categorizationFeedback)
      .where(and(eq(categorizationFeedback.householdId, fx.ctx.householdId), eq(categorizationFeedback.categoryId, b)));
    expect(fb.length).toBeGreaterThan(0);
  });
});

describe("category merge repoints feedback", () => {
  it("moves non-conflicting rows and sums counts on conflict", async () => {
    const fx = await fixture();
    const src = await cat(fx.ctx, "Src");
    const dst = await cat(fx.ctx, "Dst");
    const row = (feature: string, categoryId: string, count: number) =>
      db.insert(categorizationFeedback).values({ householdId: fx.ctx.householdId, feature, categoryId, count }).returning();
    await row("payee:a", src, 2);
    await row("payee:a", dst, 3);
    await row("token:b", src, 4);
    await mergeCategories(fx.ctx, { sourceId: src, targetId: dst });
    const rows = await db.select().from(categorizationFeedback).where(eq(categorizationFeedback.householdId, fx.ctx.householdId));
    expect(rows.every((r) => r.categoryId === dst)).toBe(true);
    expect(Object.fromEntries(rows.map((r) => [r.feature, r.count]))).toEqual({ "payee:a": 5, "token:b": 4 });
  });

  it("works through recordCorrection feedback created by real corrections", async () => {
    const fx = await fixture();
    const src = await cat(fx.ctx, "Src2");
    const dst = await cat(fx.ctx, "Dst2");
    const t = await spend(fx, "Stall", { categoryId: null });
    await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: src });
    await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: dst });
    await mergeCategories(fx.ctx, { sourceId: src, targetId: dst });
    const rows = await db.select().from(categorizationFeedback).where(eq(categorizationFeedback.householdId, fx.ctx.householdId));
    expect(rows.every((r) => r.categoryId === dst)).toBe(true);
    expect(rows.some((r) => r.count === 2)).toBe(true);
  });
});

describe("listBudgetMoves", () => {
  it("lists live moves with names, hides reversed, isolates tenants", async () => {
    const fx = await fixture();
    const a = await cat(fx.ctx, "Alpha");
    const c = await cat(fx.ctx, "Gamma");
    const b = await createBudget(fx.ctx, { name: "Env", method: "envelope", periodType: "monthly" });
    for (const x of [a, c]) {
      await setBudgetCategory(fx.ctx, { budgetId: b.id, categoryId: x });
      await setAllocation(fx.ctx, { budgetId: b.id, categoryId: x, periodStart: "2026-03-01", amount: 10000n });
    }
    const m1 = await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-03-14", fromCategoryId: a, toCategoryId: c, amount: 1000n, reason: "top up" });
    await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-03-02", fromCategoryId: null, toCategoryId: a, amount: 500n });
    await moveMoney(fx.ctx, { budgetId: b.id, periodStart: "2026-04-02", fromCategoryId: a, toCategoryId: null, amount: 100n });

    let list = await listBudgetMoves(fx.ctx, { budgetId: b.id, periodStart: "2026-03-01" });
    expect(list).toHaveLength(2);
    expect(list.find((m) => m.id === m1.id)).toMatchObject({ from: "Alpha", to: "Gamma", amount: 1000n, reason: "top up" });
    expect(list.some((m) => m.from === "Unassigned" && m.to === "Alpha")).toBe(true);

    await reverseMove(fx.ctx, { moveId: m1.id });
    list = await listBudgetMoves(fx.ctx, { budgetId: b.id, periodStart: "2026-03-01" });
    expect(list).toHaveLength(1);

    const other = await fixture();
    await expect(listBudgetMoves(other.ctx, { budgetId: b.id })).rejects.toThrow(/not found/i);
  });
});

describe("base currency lock", () => {
  it("allows a change before the first transaction and refuses it after", async () => {
    const { ctx } = await makeUser();
    await updateHousehold(ctx, { baseCurrency: "EUR" });
    const a = await createAccount(ctx, { name: "Main", type: "bank", currency: "EUR" });
    await createTransaction(ctx, { accountId: a.id, date: "2026-01-05", amount: -100n, type: "expense" });
    await expect(updateHousehold(ctx, { baseCurrency: "GBP" })).rejects.toBeInstanceOf(ConflictError);
  });
});
