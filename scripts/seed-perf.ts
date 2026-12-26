/**
 * Perf harness: seeds one household with 100k transactions over 10 years into a throwaway
 * database (networthless_perf on :5433), then times the dashboard data loaders and the
 * transaction list filters straight through the services.
 *
 *   pnpm tsx scripts/seed-perf.ts            drop + recreate the DB, seed, measure
 *   pnpm tsx scripts/seed-perf.ts --measure  measure only, reuse the seeded DB
 */
import postgres from "postgres";

const ADMIN_URL = process.env.PERF_ADMIN_URL ?? "postgres://networthless:networthless@localhost:5433/postgres";
const DB_NAME = "networthless_perf";
const PERF_URL = ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${DB_NAME}$1`);
process.env.DATABASE_URL = PERF_URL;
process.env.MASTER_KEY ??= "RZDiUaxPkhJk6pFkFM28/nULZ1KrsloPX7scAzmlj0c=";

const TOTAL = 100_000;
const YEARS = 10;
const CHUNK = 2000;
const measureOnly = process.argv.includes("--measure");

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function recreateDb() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${DB_NAME} with (force)`);
    await admin.unsafe(`create database ${DB_NAME}`);
  } finally {
    await admin.end();
  }
  const { runMigrations } = await import("../src/db/migrate");
  await runMigrations(PERF_URL);
}

async function seed() {
  await recreateDb();
  const { db } = await import("../src/db");
  const { category, payee } = await import("../src/db/schema/categorization");
  const { transaction, transactionSplit } = await import("../src/db/schema/transactions");
  const { register, resolveSession } = await import("../src/server/services/auth");
  const { createAccount } = await import("../src/server/services/accounts");
  const { applyStarterTemplate } = await import("../src/server/services/categories");
  const { and, eq, isNull, sql } = await import("drizzle-orm");

  const s = await register({
    name: "Perf User",
    email: "perf@example.test",
    password: "correct horse battery staple",
    baseCurrency: "USD",
    timezone: "UTC",
  });
  const ctx = (await resolveSession(s.token))!;
  await applyStarterTemplate(ctx, {});
  const types = ["bank", "bank", "credit_card", "cash", "bank", "credit_card", "bank", "cash", "investment", "bank"] as const;
  const accts = [];
  for (let i = 0; i < types.length; i++) {
    accts.push(await createAccount(ctx, { name: `Account ${i + 1}`, type: types[i], currency: "USD", openingBalance: "1000.00" }));
  }
  const cats = await db
    .select({ id: category.id })
    .from(category)
    .where(and(eq(category.householdId, ctx.householdId), isNull(category.deletedAt)));
  const payeeRows = Array.from({ length: 400 }, (_, i) => ({
    id: crypto.randomUUID(),
    householdId: ctx.householdId,
    name: `Payee ${i + 1}`,
  }));
  await db.insert(payee).values(payeeRows);

  const rand = rng(42);
  const today = new Date();
  const endMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const startMs = Date.UTC(today.getUTCFullYear() - YEARS, today.getUTCMonth(), today.getUTCDate());
  const spanDays = Math.floor((endMs - startMs) / 86_400_000);

  const t0 = performance.now();
  for (let off = 0; off < TOTAL; off += CHUNK) {
    const txs: (typeof transaction.$inferInsert)[] = [];
    const splits: (typeof transactionSplit.$inferInsert)[] = [];
    for (let i = off; i < Math.min(off + CHUNK, TOTAL); i++) {
      const id = crypto.randomUUID();
      const date = new Date(startMs + Math.floor(rand() * spanDays) * 86_400_000).toISOString().slice(0, 10);
      const income = rand() < 0.08;
      const mag = BigInt(Math.floor(200 + rand() * rand() * 30_000));
      const amount = income ? mag * 10n : -mag;
      const a = accts[Math.floor(rand() * accts.length)];
      const p = payeeRows[Math.floor(rand() * payeeRows.length)];
      const c = cats[Math.floor(rand() * cats.length)];
      txs.push({
        id,
        householdId: ctx.householdId,
        accountId: a.id,
        date,
        amount,
        currency: "USD",
        amountBase: amount,
        fxRate: "1",
        fxRateSource: "auto",
        type: income ? "income" : "expense",
        status: "cleared",
        payeeId: p.id,
        rawPayee: `PAYEE ${p.name.slice(6)} #${i}`,
        notes: rand() < 0.2 ? `note ${i} groceries` : null,
      });
      splits.push({ householdId: ctx.householdId, transactionId: id, categoryId: c.id, amount, amountBase: amount });
    }
    await db.insert(transaction).values(txs);
    await db.insert(transactionSplit).values(splits);
  }
  await db.execute(sql`analyze`);
  console.log(`seeded ${TOTAL} transactions in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
}

async function measure() {
  const { db } = await import("../src/db");
  const { eq } = await import("drizzle-orm");
  const { householdMember } = await import("../src/db/schema/identity");
  const { category, payee } = await import("../src/db/schema/categorization");
  const { account } = await import("../src/db/schema/accounts");
  const { spendingByCategory, incomeVsExpenses } = await import("../src/server/services/reports");
  const { getAccountBalances, netWorth } = await import("../src/server/services/accounts");
  const { listTransactions } = await import("../src/server/services/transactions");

  const [m] = await db.select().from(householdMember).limit(1);
  const ctx = { userId: m.userId, householdId: m.householdId, role: "owner" as const, actor: "user" as const };
  const [cat] = await db.select({ id: category.id }).from(category).where(eq(category.householdId, ctx.householdId)).limit(1);
  const [pay] = await db.select({ id: payee.id }).from(payee).where(eq(payee.householdId, ctx.householdId)).limit(1);
  const [acct] = await db.select({ id: account.id }).from(account).where(eq(account.householdId, ctx.householdId)).limit(1);

  const now = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const to = iso(now);
  const monthStart = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
  const yearAgo = iso(new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1)));

  async function time(label: string, fn: () => Promise<unknown>, runs = 5) {
    await fn(); // warm
    const ms: number[] = [];
    for (let i = 0; i < runs; i++) {
      const s = performance.now();
      await fn();
      ms.push(performance.now() - s);
    }
    ms.sort((a, b) => a - b);
    const med = ms[Math.floor(ms.length / 2)];
    console.log(`${label.padEnd(36)} median ${med.toFixed(0).padStart(5)} ms  max ${ms[ms.length - 1].toFixed(0).padStart(5)} ms`);
    return med;
  }

  console.log("-- dashboard loaders");
  const dash = [
    await time("spendingByCategory (month)", () => spendingByCategory(ctx, { dateFrom: monthStart, dateTo: to })),
    await time("spendingByCategory (12 months)", () => spendingByCategory(ctx, { dateFrom: yearAgo, dateTo: to })),
    await time("incomeVsExpenses (12 months)", () => incomeVsExpenses(ctx, { dateFrom: yearAgo, dateTo: to, granularity: "month" })),
    await time("getAccountBalances", () => getAccountBalances(ctx, {})),
    await time("netWorth", () => netWorth(ctx, {})),
  ];
  console.log(`dashboard total (sum of medians): ${dash.reduce((a, b) => a + b, 0).toFixed(0)} ms  (target < 1500)`);

  console.log("-- listTransactions");
  const list = [
    await time("no filter, first page", () => listTransactions(ctx, {})),
    await time("date range 1 month", () => listTransactions(ctx, { dateFrom: monthStart, dateTo: to })),
    await time("account", () => listTransactions(ctx, { accountIds: [acct.id] })),
    await time("category", () => listTransactions(ctx, { categoryIds: [cat.id] })),
    await time("payee", () => listTransactions(ctx, { payeeIds: [pay.id] })),
    await time("text 'groceries'", () => listTransactions(ctx, { text: "groceries" })),
    await time("amount range", () => listTransactions(ctx, { amountMin: "1000", amountMax: "5000" })),
    await time("sort by amount", () => listTransactions(ctx, { sortBy: "amount" })),
    await time("offset 50000", () => listTransactions(ctx, { offset: 50_000 })),
  ];
  console.log(`list worst median: ${Math.max(...list).toFixed(0)} ms  (target < 300)`);
}

async function main() {
  if (!measureOnly) await seed();
  await measure();
  const { closeDb } = await import("../src/db");
  await closeDb();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
