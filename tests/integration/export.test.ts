import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { budget, budgetAllocation, budgetCategory } from "@/db/schema/budgets";
import { category, payee, tag } from "@/db/schema/categorization";
import { apiToken, session, user } from "@/db/schema/identity";
import { backupRun } from "@/db/schema/ops";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import { ValidationError } from "@/server/errors";
import { lastBackupStatus, listBackupRuns } from "@/server/services/backups";
import { csvField, exportFullJson, exportTransactionsCsv } from "@/server/services/export";

type Ctx = Awaited<ReturnType<typeof makeUser>>["ctx"];

/** Seeds one household with two accounts, categories, tags and a few transactions. Rows go in directly; the export is what is under test. */
async function seed(ctx: Ctx) {
  const h = ctx.householdId;
  const [checking] = await db
    .insert(account)
    .values({ householdId: h, name: "Checking, main", type: "bank", currency: "USD" })
    .returning();
  const [savings] = await db
    .insert(account)
    .values({ householdId: h, name: "Savings", type: "bank", currency: "USD" })
    .returning();
  const [demoAcct] = await db
    .insert(account)
    .values({ householdId: h, name: "DEMO_ACCOUNT_NAME", type: "bank", currency: "USD", isDemo: true })
    .returning();
  const [food] = await db.insert(category).values({ householdId: h, name: "Food", type: "expense" }).returning();
  const [transport] = await db
    .insert(category)
    .values({ householdId: h, name: "Transport", type: "expense" })
    .returning();
  const [cafe] = await db
    .insert(payee)
    .values({ householdId: h, name: 'Cafe "Central", Inc' })
    .returning();
  const [work] = await db.insert(tag).values({ householdId: h, name: "work" }).returning();
  const [lunch] = await db.insert(tag).values({ householdId: h, name: "lunch" }).returning();

  // tx1: one split, quoted payee and account, multi-line notes, two tags.
  const [tx1] = await db
    .insert(transaction)
    .values({
      householdId: h,
      accountId: checking.id,
      date: "2026-01-05",
      amount: -1250n,
      currency: "USD",
      amountBase: -1250n,
      type: "expense",
      status: "cleared",
      payeeId: cafe.id,
      notes: 'says "hi"\nthere',
    })
    .returning();
  await db.insert(transactionSplit).values({
    householdId: h,
    transactionId: tx1.id,
    categoryId: food.id,
    amount: -1250n,
    amountBase: -1250n,
  });
  await db.insert(transactionTag).values([
    { householdId: h, transactionId: tx1.id, tagId: work.id },
    { householdId: h, transactionId: tx1.id, tagId: lunch.id },
  ]);

  // tx2: two splits that sum to the transaction amount, no payee, no notes.
  const [tx2] = await db
    .insert(transaction)
    .values({
      householdId: h,
      accountId: checking.id,
      date: "2026-01-10",
      amount: -10000n,
      currency: "USD",
      amountBase: -10000n,
      type: "expense",
      status: "cleared",
    })
    .returning();
  await db.insert(transactionSplit).values([
    { householdId: h, transactionId: tx2.id, categoryId: food.id, amount: -6000n, amountBase: -6000n },
    { householdId: h, transactionId: tx2.id, categoryId: transport.id, amount: -4000n, amountBase: -4000n },
  ]);

  // tx3: income on savings, later date.
  const [tx3] = await db
    .insert(transaction)
    .values({
      householdId: h,
      accountId: savings.id,
      date: "2026-02-01",
      amount: 50000n,
      currency: "USD",
      amountBase: 50000n,
      type: "income",
      status: "cleared",
    })
    .returning();

  // Demo transaction on the real account: must never appear in any export.
  await db.insert(transaction).values({
    householdId: h,
    accountId: checking.id,
    date: "2026-01-06",
    amount: -999n,
    currency: "USD",
    amountBase: -999n,
    type: "expense",
    status: "cleared",
    notes: "DEMO_ROW_MARK",
    isDemo: true,
  });

  return { checking, savings, demoAcct, food, transport, tx1, tx2, tx3 };
}

describe("csvField (RFC 4180)", () => {
  it("quotes only when needed and doubles inner quotes", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "x"')).toBe('"say ""x"""');
    expect(csvField("line1\nline2")).toBe('"line1\nline2"');
    expect(csvField("cr\rhere")).toBe('"cr\rhere"');
    expect(csvField(null)).toBe("");
    expect(csvField(undefined)).toBe("");
  });
});

describe("exportTransactionsCsv", () => {
  it("writes header, quotes fields, one line per split, decimal amounts", async () => {
    const a = await makeUser();
    await seed(a.ctx);
    const csv = await exportTransactionsCsv(a.ctx, {});

    const header = "date,account,payee,category,amount,currency,amount_base,status,tags,notes";
    const row1 =
      '2026-01-05,"Checking, main","Cafe ""Central"", Inc",Food,-12.50,USD,-12.50,cleared,lunch;work,"says ""hi""\nthere"';
    const row2a = "2026-01-10,\"Checking, main\",,Food,-60.00,USD,-60.00,cleared,,";
    const row2b = "2026-01-10,\"Checking, main\",,Transport,-40.00,USD,-40.00,cleared,,";
    const row3 = "2026-02-01,Savings,,,500.00,USD,500.00,cleared,,";

    expect(csv.startsWith(header + "\r\n")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    // Order: date, then id. Demo row is absent.
    expect(csv).toBe([header, row1, row2a, row2b, row3].join("\r\n") + "\r\n");
    expect(csv).not.toContain("DEMO_ROW_MARK");
    expect(csv).not.toContain("DEMO_ACCOUNT_NAME");
  });

  it("filters by dateFrom, dateTo and accountIds; ignores other keys", async () => {
    const a = await makeUser();
    const s = await seed(a.ctx);

    const fromJan6 = await exportTransactionsCsv(a.ctx, { dateFrom: "2026-01-06", whatever: 1 });
    expect(fromJan6).not.toContain("2026-01-05");
    expect(fromJan6).toContain("2026-01-10");
    expect(fromJan6).toContain("2026-02-01");

    const toJan9 = await exportTransactionsCsv(a.ctx, { dateTo: "2026-01-09" });
    expect(toJan9).toContain("2026-01-05");
    expect(toJan9).not.toContain("2026-01-10");

    const savingsOnly = await exportTransactionsCsv(a.ctx, { accountIds: [s.savings.id] });
    expect(savingsOnly.trim().split("\r\n")).toHaveLength(2);
    expect(savingsOnly).toContain("2026-02-01");
  });

  it("rejects dateFrom after dateTo and malformed dates", async () => {
    const a = await makeUser();
    await expect(
      exportTransactionsCsv(a.ctx, { dateFrom: "2026-02-01", dateTo: "2026-01-01" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(exportTransactionsCsv(a.ctx, { dateFrom: "2026-02-30" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("allows a viewer and never shows another household", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await seed(a.ctx);
    await db.insert(account).values({ householdId: b.ctx.householdId, name: "B_ACCOUNT", type: "bank", currency: "USD" });
    const [bAcct] = await db.select().from(account).where(eq(account.householdId, b.ctx.householdId));
    await db.insert(transaction).values({
      householdId: b.ctx.householdId,
      accountId: bAcct.id,
      date: "2026-01-05",
      amount: -1n,
      currency: "USD",
      amountBase: -1n,
      type: "expense",
      status: "cleared",
      notes: "B_SECRET_NOTE",
    });

    const viewerCsv = await exportTransactionsCsv({ ...a.ctx, role: "viewer" }, {});
    expect(viewerCsv).toContain("Checking, main");
    expect(viewerCsv).not.toContain("B_SECRET_NOTE");
    expect(viewerCsv).not.toContain("B_ACCOUNT");

    const bCsv = await exportTransactionsCsv(b.ctx, {});
    expect(bCsv).toContain("B_SECRET_NOTE");
    expect(bCsv).not.toContain("Savings");
  });
});

describe("exportFullJson", () => {
  it("is versioned, uses string money, nests splits and tags, and skips demo rows", async () => {
    const a = await makeUser();
    await seed(a.ctx);
    const raw = await exportFullJson(a.ctx, {});
    const text = JSON.stringify(raw);
    const data = raw as {
      schemaVersion: number;
      household: { name: string; baseCurrency: string };
      accounts: { name: string }[];
      transactions: { notes: string | null; amount: string; splits: { amount: string }[]; tagIds: string[] }[];
      categories: { name: string }[];
    };

    expect(data.schemaVersion).toBe(1);
    expect(data.household.baseCurrency).toBe("USD");
    expect(data.accounts.map((x) => x.name).sort()).toEqual(["Checking, main", "Savings"]);
    expect(data.categories.map((x) => x.name)).toEqual(expect.arrayContaining(["Food", "Transport"]));

    expect(data.transactions).toHaveLength(3);
    expect(text).not.toContain("DEMO_ROW_MARK");
    expect(text).not.toContain("DEMO_ACCOUNT_NAME");

    const tx1 = data.transactions.find((t) => t.notes === 'says "hi"\nthere')!;
    expect(tx1.amount).toBe("-1250");
    expect(typeof tx1.amount).toBe("string");
    expect(tx1.splits).toHaveLength(1);
    expect(tx1.tagIds).toHaveLength(2);

    const tx2 = data.transactions.find((t) => t.splits.length === 2)!;
    expect(tx2.splits.map((s) => s.amount).sort()).toEqual(["-4000", "-6000"]);
  });

  it("excludes secrets: password hash, session token hash, API token hash, raw session token", async () => {
    const a = await makeUser();
    await seed(a.ctx);
    await db.insert(apiToken).values({
      householdId: a.ctx.householdId,
      userId: a.ctx.userId,
      name: "ci",
      tokenHash: "HASH_API_TOKEN_SECRET_42",
    });
    const [u] = await db.select().from(user).where(eq(user.id, a.ctx.userId));
    const sessions = await db.select().from(session).where(eq(session.userId, a.ctx.userId));

    const text = JSON.stringify(await exportFullJson(a.ctx, {}));
    expect(text).not.toContain("HASH_API_TOKEN_SECRET_42");
    expect(text).not.toContain(u.passwordHash);
    for (const s of sessions) expect(text).not.toContain(s.tokenHash);
    expect(text).not.toContain(a.token);
    expect(text).not.toContain("passwordHash");
    expect(text).not.toContain("tokenHash");
    expect(text).not.toContain(a.email);
  });

  it("nests budget categories and allocations with string amounts", async () => {
    const a = await makeUser();
    const s = await seed(a.ctx);
    const [b] = await db
      .insert(budget)
      .values({ householdId: a.ctx.householdId, name: "Monthly", currency: "USD" })
      .returning();
    const [bc] = await db
      .insert(budgetCategory)
      .values({ householdId: a.ctx.householdId, budgetId: b.id, categoryId: s.food.id })
      .returning();
    await db.insert(budgetAllocation).values({
      householdId: a.ctx.householdId,
      budgetCategoryId: bc.id,
      periodStart: "2026-01-01",
      amount: 60000n,
    });

    const data = (await exportFullJson(a.ctx, {})) as {
      budgets: { name: string; categories: { allocations: { amount: string; periodStart: string }[] }[] }[];
    };
    const mine = data.budgets.find((x) => x.name === "Monthly")!;
    expect(mine.categories[0].allocations).toEqual([
      expect.objectContaining({ amount: "60000", periodStart: "2026-01-01" }),
    ]);
  });

  it("is tenant isolated", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await seed(a.ctx);
    await db.insert(account).values({ householdId: b.ctx.householdId, name: "B_ONLY", type: "bank", currency: "USD" });
    const aText = JSON.stringify(await exportFullJson(a.ctx, {}));
    const bText = JSON.stringify(await exportFullJson(b.ctx, {}));
    expect(aText).not.toContain("B_ONLY");
    expect(aText).not.toContain(b.ctx.householdId);
    expect(bText).not.toContain("Checking, main");
    expect(bText).not.toContain("Cafe");
  });
});

describe("backup run reads", () => {
  it("reports the newest run and the newest success, and hides other households' runs", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const [ok] = await db
      .insert(backupRun)
      .values({
        status: "succeeded",
        path: "/backups/x-ok.dump.age",
        sizeBytes: 10,
        startedAt: new Date("2026-03-01T03:00:00Z"),
        finishedAt: new Date("2026-03-01T03:01:00Z"),
      })
      .returning();
    const [failed] = await db
      .insert(backupRun)
      .values({
        status: "failed",
        error: "pg_dump or encryption failed",
        startedAt: new Date("2026-03-02T03:00:00Z"),
        finishedAt: new Date("2026-03-02T03:00:05Z"),
      })
      .returning();
    const [bOnly] = await db
      .insert(backupRun)
      .values({
        householdId: b.ctx.householdId,
        status: "succeeded",
        startedAt: new Date("2026-03-03T03:00:00Z"),
        finishedAt: new Date("2026-03-03T03:01:00Z"),
      })
      .returning();

    const status = await lastBackupStatus(a.ctx, {});
    expect(status.status).toBe("failed");
    expect(status.lastRun?.id).toBe(failed.id);
    expect(status.lastSucceeded).not.toBeNull();

    const runs = await listBackupRuns(a.ctx, {});
    const ids = runs.map((r) => r.id);
    expect(ids).toContain(ok.id);
    expect(ids).toContain(failed.id);
    expect(ids).not.toContain(bOnly.id);

    const bRuns = await listBackupRuns(b.ctx, {});
    expect(bRuns.map((r) => r.id)).toContain(bOnly.id);
  });
});
