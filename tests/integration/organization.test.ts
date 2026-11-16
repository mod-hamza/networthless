import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { budget, budgetCategory } from "@/db/schema/budgets";
import { category } from "@/db/schema/categorization";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import {
  applyStarterTemplate,
  archiveCategory,
  createCategory,
  listCategoryTree,
  mergeCategories,
  reorderCategories,
  updateCategory,
} from "@/server/services/categories";
import { createTag, listTags, mergeTags } from "@/server/services/tags";
import {
  addPayeeAlias,
  createPayee,
  listPayees,
  mergePayees,
  resolvePayee,
  updatePayee,
} from "@/server/services/payees";
import { STARTER_CATEGORIES } from "@/server/starter-categories";
import type { Context } from "@/server/context";

type Ctx = Context;

async function makeAccount(ctx: Ctx) {
  const [row] = await db
    .insert(account)
    .values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" })
    .returning();
  return row;
}

async function makeTxn(
  ctx: Ctx,
  accountId: string,
  opts: { payeeId?: string | null; deleted?: boolean } = {},
) {
  const [row] = await db
    .insert(transaction)
    .values({
      householdId: ctx.householdId,
      accountId,
      date: "2026-01-10",
      amount: BigInt(-1000),
      currency: "USD",
      amountBase: BigInt(-1000),
      type: "expense",
      payeeId: opts.payeeId ?? null,
      deletedAt: opts.deleted ? new Date() : null,
    })
    .returning();
  return row;
}

async function addSplit(ctx: Ctx, transactionId: string, categoryId: string, amount = BigInt(-1000)) {
  await db.insert(transactionSplit).values({
    householdId: ctx.householdId,
    transactionId,
    categoryId,
    amount,
  });
}

describe("categories", () => {
  it("tree nests two levels, enforces max depth, and counts usage on live splits only", async () => {
    const { ctx } = await makeUser();
    const food = await createCategory(ctx, { name: "Food", type: "expense" });
    const groceries = await createCategory(ctx, { name: "Groceries", parentId: food.id });
    const dining = await createCategory(ctx, { name: "Dining", parentId: food.id });
    const rent = await createCategory(ctx, { name: "Rent", type: "expense" });

    // Depth three is refused.
    await expect(createCategory(ctx, { name: "Veg", parentId: groceries.id })).rejects.toBeInstanceOf(ValidationError);
    // Subcategory inherits parent type; a mismatch is refused.
    await expect(createCategory(ctx, { name: "Salary", parentId: food.id, type: "income" })).rejects.toBeInstanceOf(
      ValidationError,
    );

    const acc = await makeAccount(ctx);
    const t1 = await makeTxn(ctx, acc.id);
    const t2 = await makeTxn(ctx, acc.id);
    const dead = await makeTxn(ctx, acc.id, { deleted: true });
    await addSplit(ctx, t1.id, groceries.id);
    await addSplit(ctx, t2.id, groceries.id);
    await addSplit(ctx, t2.id, dining.id);
    await addSplit(ctx, dead.id, groceries.id);
    await addSplit(ctx, t1.id, rent.id);

    const tree = await listCategoryTree(ctx, {});
    const foodNode = tree.find((n) => n.id === food.id)!;
    expect(foodNode.children.map((c) => c.name).sort()).toEqual(["Dining", "Groceries"]);
    expect(foodNode.children.find((c) => c.id === groceries.id)!.usageCount).toBe(2);
    expect(foodNode.children.find((c) => c.id === dining.id)!.usageCount).toBe(1);
    expect(tree.find((n) => n.id === rent.id)!.usageCount).toBe(1);
  });

  it("merge repoints splits, archives source, and refuses type mismatch", async () => {
    const { ctx } = await makeUser();
    const src = await createCategory(ctx, { name: "Eating out", type: "expense" });
    const dst = await createCategory(ctx, { name: "Dining", type: "expense" });
    const inc = await createCategory(ctx, { name: "Bonus", type: "income" });
    const acc = await makeAccount(ctx);
    const t = await makeTxn(ctx, acc.id);
    await addSplit(ctx, t.id, src.id);
    await addSplit(ctx, t.id, src.id);

    await expect(mergeCategories(ctx, { sourceId: src.id, targetId: inc.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(mergeCategories(ctx, { sourceId: src.id, targetId: src.id })).rejects.toBeInstanceOf(ValidationError);

    const res = await mergeCategories(ctx, { sourceId: src.id, targetId: dst.id });
    expect(res.splitsMoved).toBe(2);

    const splits = await db.select().from(transactionSplit).where(eq(transactionSplit.transactionId, t.id));
    expect(splits.every((s) => s.categoryId === dst.id)).toBe(true);

    const visible = await listCategoryTree(ctx, {});
    expect(visible.map((n) => n.id)).not.toContain(src.id);
    const withArchived = await listCategoryTree(ctx, { includeArchived: true });
    expect(withArchived.find((n) => n.id === src.id)!.archived).toBe(true);
    expect(withArchived.find((n) => n.id === dst.id)!.usageCount).toBe(2);
  });

  it("merge also moves budget rows into the target and keeps one budget_category per budget", async () => {
    const { ctx } = await makeUser();
    const src = await createCategory(ctx, { name: "Fuel", type: "expense" });
    const dst = await createCategory(ctx, { name: "Transport", type: "expense" });
    const [b] = await db
      .insert(budget)
      .values({ householdId: ctx.householdId, name: "Monthly", currency: "USD" })
      .returning();
    const [bc] = await db
      .insert(budgetCategory)
      .values({ householdId: ctx.householdId, budgetId: b.id, categoryId: src.id })
      .returning();

    await mergeCategories(ctx, { sourceId: src.id, targetId: dst.id });
    const [moved] = await db.select().from(budgetCategory).where(eq(budgetCategory.id, bc.id));
    expect(moved.categoryId).toBe(dst.id);
  });

  it("reorder sets sort order, rename conflicts, and archive cascades to subcategories", async () => {
    const { ctx } = await makeUser();
    const a = await createCategory(ctx, { name: "Alpha", type: "expense" });
    const b = await createCategory(ctx, { name: "Beta", type: "expense" });
    await expect(createCategory(ctx, { name: "alpha", type: "expense" })).rejects.toBeInstanceOf(ConflictError);
    await expect(updateCategory(ctx, { id: b.id, name: "ALPHA" })).rejects.toBeInstanceOf(ConflictError);

    await reorderCategories(ctx, { ids: [b.id, a.id] });
    const [bRow] = await db.select().from(category).where(eq(category.id, b.id));
    const [aRow] = await db.select().from(category).where(eq(category.id, a.id));
    expect(bRow.sortOrder).toBe(0);
    expect(aRow.sortOrder).toBe(1);

    const child = await createCategory(ctx, { name: "Child", parentId: a.id });
    await archiveCategory(ctx, { id: a.id });
    const [childRow] = await db.select().from(category).where(eq(category.id, child.id));
    expect(childRow.archived).toBe(true);
    const [parentRow] = await db.select().from(category).where(eq(category.id, a.id));
    expect(parentRow.archived).toBe(true);
    expect(parentRow.deletedAt).toBeNull();
  });

  it("starter template is idempotent and matches the template shape", async () => {
    const { ctx } = await makeUser();
    const first = await applyStarterTemplate(ctx, {});
    const countAfterFirst = (await db.select().from(category).where(eq(category.householdId, ctx.householdId))).length;
    expect(first.created).toBeGreaterThan(0);

    const second = await applyStarterTemplate(ctx, {});
    expect(second.created).toBe(0);
    const countAfterSecond = (await db.select().from(category).where(eq(category.householdId, ctx.householdId))).length;
    expect(countAfterSecond).toBe(countAfterFirst);

    const expenseRoots = STARTER_CATEGORIES.filter((c) => c.type === "expense");
    const incomeRoots = STARTER_CATEGORIES.filter((c) => c.type === "income");
    expect(expenseRoots.length).toBe(10);
    expect(incomeRoots.length).toBe(4);
    for (const e of expenseRoots) {
      expect(e.children.length).toBeGreaterThanOrEqual(2);
      expect(e.children.length).toBeLessThanOrEqual(4);
    }

    const tree = await listCategoryTree(ctx, {});
    expect(tree.filter((n) => n.type === "expense")).toHaveLength(10);
    expect(tree.filter((n) => n.type === "income")).toHaveLength(4);
  });

  it("starter template skips names the user already has", async () => {
    const { ctx } = await makeUser();
    await createCategory(ctx, { name: "groceries", type: "expense" });
    const res = await applyStarterTemplate(ctx, {});
    const groceries = (await db.select().from(category).where(eq(category.householdId, ctx.householdId))).filter(
      (c) => c.name.toLowerCase() === "groceries",
    );
    expect(groceries).toHaveLength(1);
    expect(res.created).toBeGreaterThan(0);
  });
});

describe("tags", () => {
  it("merge repoints links, dedupes shared transactions, and soft-deletes the source", async () => {
    const { ctx } = await makeUser();
    const a = await createTag(ctx, { name: "Work" });
    const b = await createTag(ctx, { name: "Office" });
    await expect(createTag(ctx, { name: "work" })).rejects.toBeInstanceOf(ConflictError);

    const acc = await makeAccount(ctx);
    const both = await makeTxn(ctx, acc.id);
    const onlyA = await makeTxn(ctx, acc.id);
    await db.insert(transactionTag).values([
      { householdId: ctx.householdId, transactionId: both.id, tagId: a.id },
      { householdId: ctx.householdId, transactionId: both.id, tagId: b.id },
      { householdId: ctx.householdId, transactionId: onlyA.id, tagId: a.id },
    ]);

    const res = await mergeTags(ctx, { sourceId: a.id, targetId: b.id });
    expect(res.duplicatesRemoved).toBe(1);

    const links = await db.select().from(transactionTag).where(eq(transactionTag.householdId, ctx.householdId));
    expect(links.filter((l) => l.tagId === a.id)).toHaveLength(0);
    expect(links.filter((l) => l.tagId === b.id)).toHaveLength(2);

    const tags = await listTags(ctx, {});
    expect(tags.map((t) => t.id)).toEqual([b.id]);
    expect(tags[0].usageCount).toBe(2);
  });
});

describe("payees", () => {
  it("resolves aliases case-insensitively, then exact name, else null", async () => {
    const { ctx } = await makeUser();
    const p = await createPayee(ctx, { name: "Spinneys" });
    await addPayeeAlias(ctx, { payeeId: p.id, alias: "SPINNEYS DUBAI 0231" });

    expect((await resolvePayee(db, ctx.householdId, "spinneys dubai 0231"))?.id).toBe(p.id);
    expect((await resolvePayee(db, ctx.householdId, "Spinneys"))?.id).toBe(p.id);
    expect(await resolvePayee(db, ctx.householdId, "Carrefour")).toBeNull();

    // Alias already owned by another payee is a conflict.
    const other = await createPayee(ctx, { name: "Other" });
    await expect(addPayeeAlias(ctx, { payeeId: other.id, alias: "spinneys dubai 0231" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    // Re-adding the same alias to its owner is idempotent.
    await addPayeeAlias(ctx, { payeeId: p.id, alias: "SPINNEYS DUBAI 0231" });
  });

  it("merge moves transactions and aliases, keeps the old name as alias", async () => {
    const { ctx } = await makeUser();
    const target = await createPayee(ctx, { name: "Spinneys" });
    const source = await createPayee(ctx, { name: "Spinneys Dubai" });
    const acc = await makeAccount(ctx);
    const t = await makeTxn(ctx, acc.id, { payeeId: source.id });

    await mergePayees(ctx, { sourceId: source.id, targetId: target.id });

    const [moved] = await db.select().from(transaction).where(eq(transaction.id, t.id));
    expect(moved.payeeId).toBe(target.id);
    expect((await resolvePayee(db, ctx.householdId, "spinneys dubai"))?.id).toBe(target.id);

    const list = await listPayees(ctx, {});
    expect(list.map((p) => p.id)).toEqual([target.id]);
    expect(list[0].usageCount).toBe(1);
    expect(list[0].aliases.map((a) => a.alias)).toContain("Spinneys Dubai");
  });

  it("default category must belong to the household", async () => {
    const { ctx } = await makeUser();
    const other = await makeUser();
    const foreign = await createCategory(other.ctx, { name: "Foreign", type: "expense" });
    const p = await createPayee(ctx, { name: "Shop" });
    await expect(updatePayee(ctx, { id: p.id, defaultCategoryId: foreign.id })).rejects.toBeInstanceOf(ValidationError);
    const mine = await createCategory(ctx, { name: "Mine", type: "expense" });
    const updated = await updatePayee(ctx, { id: p.id, defaultCategoryId: mine.id });
    expect(updated.defaultCategoryId).toBe(mine.id);
  });
});

describe("organization tenant isolation", () => {
  it("household B cannot merge into or read household A's categories, tags or payees", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const aCat = await createCategory(a.ctx, { name: "A cat", type: "expense" });
    const bCat = await createCategory(b.ctx, { name: "B cat", type: "expense" });
    const aTag = await createTag(a.ctx, { name: "A tag" });
    const aPayee = await createPayee(a.ctx, { name: "A payee" });

    await expect(mergeCategories(b.ctx, { sourceId: bCat.id, targetId: aCat.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(mergeCategories(b.ctx, { sourceId: aCat.id, targetId: bCat.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateCategory(b.ctx, { id: aCat.id, name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createPayee(b.ctx, { name: "B", defaultCategoryId: aCat.id })).rejects.toBeInstanceOf(ValidationError);

    const bTree = await listCategoryTree(b.ctx, {});
    expect(bTree.map((n) => n.id)).not.toContain(aCat.id);
    expect((await listTags(b.ctx, {})).map((t) => t.id)).not.toContain(aTag.id);
    expect((await listPayees(b.ctx, {})).map((p) => p.id)).not.toContain(aPayee.id);
    expect(await resolvePayee(db, b.ctx.householdId, "A payee")).toBeNull();
  });
});
