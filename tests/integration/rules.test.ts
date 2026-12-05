import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category, categorizationFeedback, tag } from "@/db/schema/categorization";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import { applyRulesToTransaction, categorize, recordCorrection, setLlmHook } from "@/server/services/categorize";
import { createRule, deleteRule, listRules, previewRule, reorderRules, setRuleEnabled, updateRule } from "@/server/services/rules";
import { createTransaction } from "@/server/services/transactions";

afterEach(() => setLlmHook(null));

async function fixture() {
  const { ctx } = await makeUser();
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" }).returning();
  return { ctx, accountId: a!.id };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

async function cat(fx: Fx, name: string) {
  const [c] = await db.insert(category).values({ householdId: fx.ctx.householdId, name }).returning();
  return c!.id;
}

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function spend(fx: Fx, payeeName: string, amount: number, o: { date?: string; rawPayee?: string } = {}) {
  return createTransaction(fx.ctx, {
    accountId: fx.accountId,
    date: o.date ?? today(),
    amount: -BigInt(amount),
    payeeName,
    rawPayee: o.rawPayee ?? payeeName.toUpperCase(),
  });
}

const contains = (v: string) => ({ all: [{ field: "payee" as const, op: "contains" as const, value: v }] });
const setCat = (id: string) => [{ type: "set_category" as const, value: id }];

async function run(ctx: Context, fx: Fx, t: Awaited<ReturnType<typeof spend>>) {
  return db.transaction((tx) =>
    categorize(tx, ctx, {
      payee: t.payeeName,
      payeeId: t.payeeId,
      rawPayee: t.rawPayee,
      amount: t.amount,
      accountId: fx.accountId,
      currency: t.currency,
      date: t.date,
      tags: [],
    }),
  );
}

describe("rule CRUD and ordering", () => {
  it("first matching rule wins; reorder and disable change the winner", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const fun = await cat(fx, "Fun");
    const r1 = await createRule(fx.ctx, { name: "Food", conditions: contains("market"), actions: setCat(food) });
    const r2 = await createRule(fx.ctx, { name: "Fun", conditions: contains("market"), actions: setCat(fun) });
    expect([r1.position, r2.position]).toEqual([0, 1]);
    const t = await spend(fx, "Corner Market", 1500);

    expect((await run(fx.ctx, fx, t)).categoryId).toBe(food);
    expect((await run(fx.ctx, fx, t)).source).toBe("rule");

    await reorderRules(fx.ctx, { ids: [r2.id, r1.id] });
    expect((await listRules(fx.ctx, {})).map((r) => r.id)).toEqual([r2.id, r1.id]);
    expect((await run(fx.ctx, fx, t)).categoryId).toBe(fun);

    await setRuleEnabled(fx.ctx, { id: r2.id, enabled: false });
    expect((await run(fx.ctx, fx, t)).categoryId).toBe(food);

    await deleteRule(fx.ctx, { id: r1.id });
    const none = await run(fx.ctx, fx, t);
    expect(none.categoryId).toBeNull();
    expect(none.source).toBe("none");
  });

  it("rejects invalid conditions and foreign references", async () => {
    const fx = await fixture();
    const other = await fixture();
    const foreign = await cat(other, "Theirs");
    await expect(createRule(fx.ctx, { name: "bad", conditions: { all: [{ field: "payee", op: "regex", value: "(a+)+$" }] }, actions: setCat(foreign) })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(createRule(fx.ctx, { name: "x", conditions: contains("a"), actions: setCat(foreign) })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("update changes conditions", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const r = await createRule(fx.ctx, { name: "R", conditions: contains("zzz"), actions: setCat(food) });
    const t = await spend(fx, "Corner Market", 100);
    expect((await run(fx.ctx, fx, t)).categoryId).toBeNull();
    await updateRule(fx.ctx, { id: r.id, conditions: contains("market") });
    expect((await run(fx.ctx, fx, t)).categoryId).toBe(food);
  });
});

describe("previewRule", () => {
  it("lists last-12-month matches without saving, with a count", async () => {
    const fx = await fixture();
    await spend(fx, "Corner Market", 100, { date: daysAgo(5) });
    await spend(fx, "Corner Market", 200, { date: daysAgo(200) });
    await spend(fx, "Corner Market", 300, { date: daysAgo(800) }); // too old
    await spend(fx, "Bakery", 400);
    const res = await previewRule(fx.ctx, { conditions: contains("market") });
    expect(res.count).toBe(2);
    expect(res.transactions.map((t) => t.amount).sort()).toEqual([-200n, -100n].sort());
    expect(await listRules(fx.ctx, {})).toHaveLength(0);
  });

  it("caps the returned list but counts everything", async () => {
    const fx = await fixture();
    for (let i = 0; i < 5; i++) await spend(fx, "Corner Market", 100 + i);
    const res = await previewRule(fx.ctx, { conditions: contains("market"), limit: 3 });
    expect(res.count).toBe(5);
    expect(res.transactions).toHaveLength(3);
  });

  it("uses tags", async () => {
    const fx = await fixture();
    const [tg] = await db.insert(tag).values({ householdId: fx.ctx.householdId, name: "trip" }).returning();
    const t = await spend(fx, "Hotel", 900);
    await db.insert(transactionTag).values({ householdId: fx.ctx.householdId, transactionId: t.id, tagId: tg!.id });
    await spend(fx, "Hotel", 800);
    const res = await previewRule(fx.ctx, { conditions: { all: [{ field: "tag", op: "equals", value: "trip" }] } });
    expect(res.count).toBe(1);
  });
});

describe("learned mapping", () => {
  it("suggests below threshold, auto-applies above, and suggestRule fires at 3", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const t = await spend(fx, "Corner Market", 1500, { rawPayee: "CORNER MARKET 0042" });

    const r1 = await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: food });
    expect(r1.suggestRule).toBe(false);
    let res = await run(fx.ctx, fx, t);
    expect(res.categoryId).toBeNull();
    expect(res.suggestedCategoryId).toBe(food);
    expect(res.source).toBe("learned");
    expect(res.confidence).toBeLessThan(0.8);

    const r2 = await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: food });
    expect(r2.suggestRule).toBe(false);
    res = await run(fx.ctx, fx, t);
    expect(res.categoryId).toBeNull(); // 0.8 is not above 0.8

    const r3 = await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: food });
    expect(r3.suggestRule).toBe(true);
    expect(r3.count).toBe(3);
    res = await run(fx.ctx, fx, t);
    expect(res.categoryId).toBe(food);
    expect(res.source).toBe("learned");
    expect(res.confidence).toBeGreaterThan(0.8);

    // payee feature and token feature both stored
    const rows = await db.select().from(categorizationFeedback).where(eq(categorizationFeedback.householdId, fx.ctx.householdId));
    expect(rows.map((r) => r.feature).sort()).toEqual([`payee:${t.payeeId}`, "tok:corner market"].sort());
  });

  it("custom threshold changes auto-apply", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const t = await spend(fx, "Corner Market", 1500);
    await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: food });
    const res = await db.transaction((tx) =>
      categorize(tx, fx.ctx, { payee: t.payeeName, payeeId: t.payeeId, rawPayee: t.rawPayee, amount: t.amount, accountId: fx.accountId, currency: "USD", date: t.date }, { threshold: 0.5 }),
    );
    expect(res.categoryId).toBe(food);
  });

  it("rules beat learned mapping", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const fun = await cat(fx, "Fun");
    const t = await spend(fx, "Corner Market", 1500);
    for (let i = 0; i < 3; i++) await recordCorrection(fx.ctx, { transactionId: t.id, categoryId: food });
    await createRule(fx.ctx, { name: "Fun", conditions: contains("market"), actions: setCat(fun) });
    const res = await run(fx.ctx, fx, t);
    expect(res.categoryId).toBe(fun);
    expect(res.source).toBe("rule");
  });

  it("llm hook runs last and is validated against the household categories", async () => {
    const fx = await fixture();
    const other = await fixture();
    const food = await cat(fx, "Food");
    const foreign = await cat(other, "Theirs");
    const t = await spend(fx, "Mystery Shop", 700);

    expect((await run(fx.ctx, fx, t)).source).toBe("none"); // default hook returns null

    setLlmHook(async () => ({ categoryId: foreign, confidence: 0.9 }));
    expect((await run(fx.ctx, fx, t)).categoryId).toBeNull();

    setLlmHook(async () => ({ categoryId: food, confidence: 0.7 }));
    const res = await run(fx.ctx, fx, t);
    expect(res).toMatchObject({ categoryId: food, source: "llm", confidence: 0.7 });
  });
});

describe("applyRulesToTransaction", () => {
  it("writes category, tags, source and confidence, and records the change", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    const [tg] = await db.insert(tag).values({ householdId: fx.ctx.householdId, name: "auto" }).returning();
    await createRule(fx.ctx, {
      name: "Market",
      conditions: contains("market"),
      actions: [
        { type: "set_category", value: food },
        { type: "add_tags", value: [tg!.id] },
        { type: "set_payee", value: "Corner Market Ltd" },
        { type: "mark_reviewed", value: true },
      ],
    });
    const t = await spend(fx, "Corner Market", 1500);
    const out = await applyRulesToTransaction(fx.ctx, { id: t.id });
    expect(out.applied).toEqual(expect.arrayContaining(["set_category", "add_tags", "set_payee", "mark_reviewed"]));

    const [row] = await db.select().from(transaction).where(eq(transaction.id, t.id));
    expect(row!.categorizationSource).toBe("rule");
    expect(row!.categorizationConfidence).toBe(1);
    expect(row!.customFields).toMatchObject({ reviewed: true });
    expect(row!.payeeId).not.toBe(t.payeeId);
    const [split] = await db.select().from(transactionSplit).where(eq(transactionSplit.transactionId, t.id));
    expect(split!.categoryId).toBe(food);
    const tags = await db.select().from(transactionTag).where(eq(transactionTag.transactionId, t.id));
    expect(tags).toHaveLength(1);
  });

  it("leaves manual categorization alone unless forced", async () => {
    const fx = await fixture();
    const food = await cat(fx, "Food");
    await createRule(fx.ctx, { name: "Market", conditions: contains("market"), actions: setCat(food) });
    const t = await spend(fx, "Corner Market", 1500);
    await db.update(transaction).set({ categorizationSource: "manual" }).where(eq(transaction.id, t.id));
    expect((await applyRulesToTransaction(fx.ctx, { id: t.id })).skipped).toBe("manual");
    const forced = await applyRulesToTransaction(fx.ctx, { id: t.id, force: true });
    expect(forced.applied).toContain("set_category");
  });
});

describe("tenant isolation", () => {
  it("household B cannot read, change or learn from household A", async () => {
    const a = await fixture();
    const b = await fixture();
    const food = await cat(a, "Food");
    const rule = await createRule(a.ctx, { name: "A", conditions: contains("market"), actions: setCat(food) });
    const t = await spend(a, "Corner Market", 1500);

    expect(await listRules(b.ctx, {})).toHaveLength(0);
    await expect(updateRule(b.ctx, { id: rule.id, name: "hax" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setRuleEnabled(b.ctx, { id: rule.id, enabled: false })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteRule(b.ctx, { id: rule.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(reorderRules(b.ctx, { ids: [rule.id] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(recordCorrection(b.ctx, { transactionId: t.id, categoryId: food })).rejects.toBeInstanceOf(NotFoundError);
    await expect(applyRulesToTransaction(b.ctx, { id: t.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await previewRule(b.ctx, { conditions: contains("market") })).count).toBe(0);

    // B's pipeline ignores A's rule and feedback
    const bFood = await cat(b, "Food");
    await recordCorrection(a.ctx, { transactionId: t.id, categoryId: food });
    const bt = await spend(b, "Corner Market", 1500);
    const res = await run(b.ctx, b, bt);
    expect(res.categoryId).toBeNull();
    expect(bFood).toBeTruthy();
    const [still] = await db.select().from(transaction).where(and(eq(transaction.id, t.id), eq(transaction.householdId, a.ctx.householdId)));
    expect(still).toBeTruthy();
  });
});
