import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category } from "@/db/schema/categorization";
import { attachment } from "@/db/schema/ops";
import { subscription, subscriptionPrice } from "@/db/schema/recurring";
import { transaction } from "@/db/schema/transactions";
import { and, eq } from "drizzle-orm";
import { addDays, addMonths, fmtDate, parseDate } from "@/lib/engine/cal";
import { listJobs } from "@/server/jobs";
import { registerIntelJobs } from "@/server/jobs/intel";
import type { Context } from "@/server/context";
import { ConflictError, NotFoundError } from "@/server/errors";
import {
  dismissAnomaly,
  getAnomalySensitivity,
  listAnomalies,
  markAnomalyExpected,
  scanAnomalies,
  setAnomalySensitivity,
} from "@/server/services/anomalies";
import { uploadAttachment } from "@/server/services/attachments";
import { checkDuplicates, listDuplicates, resolveDuplicate, scanDuplicates } from "@/server/services/duplicates";
import { createTransaction } from "@/server/services/transactions";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nw-intel-"));
  process.env.ATTACHMENTS_DIR = dir;
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ATTACHMENTS_DIR;
});

const today = () => new Date().toISOString().slice(0, 10);

async function mkAccount(ctx: Context) {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "A", type: "bank", currency: "USD" }).returning();
  return a;
}
async function mkCategory(ctx: Context, name = "Food") {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name }).returning();
  return c;
}

describe("duplicates", () => {
  it("flags same account + amount + near date + similar payee; ignores the rest", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const first = await createTransaction(ctx, { accountId: a.id, date: "2026-03-10", amount: -1250, rawPayee: "Starbucks Coffee 1234" });
    const second = await createTransaction(ctx, { accountId: a.id, date: "2026-03-11", amount: -1250, rawPayee: "STARBUCKS COFFEE 1234" });
    await createTransaction(ctx, { accountId: a.id, date: "2026-03-11", amount: -1251, rawPayee: "Starbucks Coffee 1234" }); // other amount
    await createTransaction(ctx, { accountId: a.id, date: "2026-03-20", amount: -1250, rawPayee: "Starbucks Coffee 1234" }); // too far
    await createTransaction(ctx, { accountId: a.id, date: "2026-03-11", amount: -1250, rawPayee: "Electric utility" }); // other payee

    // createTransaction already flagged the pair; re-checking is idempotent.
    expect(await db.transaction((tx) => checkDuplicates(tx, ctx, second.id))).toBe(0);
    const forFirst = await listDuplicates(ctx, { transactionId: first.id });
    expect(forFirst).toHaveLength(1);
    expect(forFirst[0].other.id).toBe(second.id);
    expect(forFirst[0].isNewer).toBe(false);
    expect((await listDuplicates(ctx, { transactionId: second.id }))[0].isNewer).toBe(true);

    // scan finds nothing new once the pair exists
    expect((await scanDuplicates(ctx, {})).created).toBe(0);
  });

  it("scan finds existing pairs; merge removes the newer one and moves its attachments", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const first = await createTransaction(ctx, { accountId: a.id, date: today(), amount: -999, rawPayee: "Netflix" });
    const second = await createTransaction(ctx, { accountId: a.id, date: today(), amount: -999, rawPayee: "Netflix" });
    const PDF = Buffer.from("%PDF-1.4\nx");
    const att = await uploadAttachment(ctx, { transactionId: second.id, filename: "r.pdf", bytes: PDF, declaredType: "application/pdf" });

    expect((await scanDuplicates(ctx, {})).created).toBe(0); // createTransaction flagged it already
    const [cand] = await listDuplicates(ctx, { transactionId: first.id });
    const r = await resolveDuplicate(ctx, { candidateId: cand.candidateId, action: "merge" });
    expect(r.status).toBe("merged");
    expect(r.removedTransactionId).toBe(second.id);

    const [t2] = await db.select().from(transaction).where(eq(transaction.id, second.id));
    const [t1] = await db.select().from(transaction).where(eq(transaction.id, first.id));
    expect(t2.deletedAt).not.toBeNull();
    expect(t1.deletedAt).toBeNull();
    const [moved] = await db.select().from(attachment).where(eq(attachment.id, att.id));
    expect(moved.transactionId).toBe(first.id);
    await expect(resolveDuplicate(ctx, { candidateId: cand.candidateId, action: "dismiss" })).rejects.toBeInstanceOf(ConflictError);
  });

  it("keep_both and dismiss close the flag; other households cannot see or resolve it", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const a = await mkAccount(A.ctx);
    const t1 = await createTransaction(A.ctx, { accountId: a.id, date: today(), amount: -500, rawPayee: "Bakery" });
    const t2 = await createTransaction(A.ctx, { accountId: a.id, date: today(), amount: -500, rawPayee: "Bakery" });
    await scanDuplicates(A.ctx, {});
    const [cand] = await listDuplicates(A.ctx, { transactionId: t1.id });

    expect(await listDuplicates(B.ctx, { transactionId: t1.id })).toHaveLength(0);
    await expect(resolveDuplicate(B.ctx, { candidateId: cand.candidateId, action: "merge" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await scanDuplicates(B.ctx, {})).created).toBe(0);

    await resolveDuplicate(A.ctx, { candidateId: cand.candidateId, action: "keep_both" });
    expect(await listDuplicates(A.ctx, { transactionId: t1.id })).toHaveLength(0);
    const rows = await db.select().from(transaction).where(and(eq(transaction.householdId, A.ctx.householdId)));
    expect(rows.filter((r) => r.id === t1.id || r.id === t2.id).every((r) => r.deletedAt === null)).toBe(true);
    // a resolved pair is not re-flagged by the next scan
    expect((await scanDuplicates(A.ctx, {})).created).toBe(0);
  });
});

describe("anomalies", () => {
  async function seedGroceries(ctx: Context) {
    const a = await mkAccount(ctx);
    const c = await mkCategory(ctx);
    const amounts = [-5000, -5100, -4900, -5200, -4800, -5000, -5100, -4950];
    for (const [i, amount] of amounts.entries()) {
      await createTransaction(ctx, { accountId: a.id, date: addDays(today(), -(30 - i * 3)), amount, categoryId: c.id, payeeName: "Grocer" });
    }
    return { a, c };
  }

  it("flags a large transaction, then suppresses a similar one once marked expected", async () => {
    const { ctx } = await makeUser();
    const { a, c } = await seedGroceries(ctx);
    expect((await scanAnomalies(ctx, {})).large).toBe(0);

    const big = await createTransaction(ctx, { accountId: a.id, date: today(), amount: -60000, categoryId: c.id, payeeName: "Grocer" });
    expect((await scanAnomalies(ctx, {})).large).toBe(1);
    expect((await scanAnomalies(ctx, {})).large).toBe(0); // dedupe

    const open = await listAnomalies(ctx, {});
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe("large_transaction");
    expect(open[0].transactionId).toBe(big.id);
    expect(open[0].amount).toBe("60000");
    expect(open[0].reason).toContain("Grocer");

    await markAnomalyExpected(ctx, { id: open[0].id });
    expect(await listAnomalies(ctx, {})).toHaveLength(0);

    await createTransaction(ctx, { accountId: a.id, date: today(), amount: -62000, categoryId: c.id, payeeName: "Grocer" });
    expect((await scanAnomalies(ctx, {})).large).toBe(0); // within +/-20% of the expected one

    await createTransaction(ctx, { accountId: a.id, date: today(), amount: -200000, categoryId: c.id, payeeName: "Grocer" });
    expect((await scanAnomalies(ctx, {})).large).toBe(1); // far outside the band
  });

  it("flags a big charge from a new payee and respects dismiss", async () => {
    const { ctx } = await makeUser();
    const { a, c } = await seedGroceries(ctx);
    await createTransaction(ctx, { accountId: a.id, date: today(), amount: -90000, categoryId: c.id, payeeName: "Mystery Vendor" });
    await scanAnomalies(ctx, {});
    const open = await listAnomalies(ctx, {});
    expect(open.map((o) => o.kind)).toEqual(["new_payee_large"]);
    await dismissAnomaly(ctx, { id: open[0].id });
    expect(await listAnomalies(ctx, {})).toHaveLength(0);
    expect(await listAnomalies(ctx, { status: "dismissed", limit: 10 })).toHaveLength(1);
  });

  it("sensitivity is stored and low sensitivity flags less", async () => {
    const { ctx } = await makeUser();
    expect(await getAnomalySensitivity(ctx, {})).toBe("med");
    const a = await mkAccount(ctx);
    const c = await mkCategory(ctx);
    // Wide spread so the ratio guard does not dominate: median 5000, MAD 1250.
    for (const [i, amount] of [-3000, -5000, -7000, -4000, -6000, -5000, -3500, -6500].entries()) {
      await createTransaction(ctx, { accountId: a.id, date: addDays(today(), -(30 - i * 3)), amount, categoryId: c.id, payeeName: "Grocer" });
    }
    // robust z ~ 3.0: flagged at high (2.5), not at med (3.5) or low (5)
    await createTransaction(ctx, { accountId: a.id, date: today(), amount: -10600, categoryId: c.id, payeeName: "Grocer" });
    await setAnomalySensitivity(ctx, { sensitivity: "low" });
    expect(await getAnomalySensitivity(ctx, {})).toBe("low");
    expect((await scanAnomalies(ctx, {})).large).toBe(0);
    await setAnomalySensitivity(ctx, { sensitivity: "high" });
    expect((await scanAnomalies(ctx, {})).large).toBe(1);
  });

  it("flags category spend pace far above the norm", async () => {
    const { ctx } = await makeUser();
    const [y, m, d] = (() => {
      const p = parseDate(today());
      return [p.y, p.m, p.d];
    })();
    if (d < 5) return; // pace needs a few days into the month
    const a = await mkAccount(ctx);
    const c = await mkCategory(ctx, "Fun");
    const monthStart = fmtDate(y, m, 1);
    for (let k = 1; k <= 6; k++) {
      for (const dayOffset of [1, 2]) {
        await createTransaction(ctx, { accountId: a.id, date: addDays(addMonths(monthStart, -k), dayOffset), amount: -5000 - k * 100, categoryId: c.id, payeeName: `Fun ${dayOffset}` });
      }
    }
    for (let i = 0; i < 4; i++) {
      await createTransaction(ctx, { accountId: a.id, date: addDays(monthStart, i), amount: -9000, categoryId: c.id, payeeName: `Fun ${i}` });
    }
    expect((await scanAnomalies(ctx, {})).pace).toBe(1);
    expect((await scanAnomalies(ctx, {})).pace).toBe(0);
    expect((await listAnomalies(ctx, {})).some((o) => o.kind === "category_pace")).toBe(true);
  });

  it("turns a subscription price change into an alert once", async () => {
    const { ctx } = await makeUser();
    const [s] = await db.insert(subscription).values({ householdId: ctx.householdId, name: "Streamy", amount: 1599n, currency: "USD" }).returning();
    await db.insert(subscriptionPrice).values([
      { householdId: ctx.householdId, subscriptionId: s.id, effectiveDate: addDays(today(), -30), amount: 999n, currency: "USD" },
      { householdId: ctx.householdId, subscriptionId: s.id, effectiveDate: addDays(today(), -2), amount: 1599n, currency: "USD" },
    ]);
    await scanAnomalies(ctx, {});
    await scanAnomalies(ctx, {});
    const open = await listAnomalies(ctx, {});
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe("subscription_price_change");
    expect(open[0].reason).toContain("Streamy");
  });

  it("is isolated between households", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const { a, c } = await seedGroceries(A.ctx);
    await createTransaction(A.ctx, { accountId: a.id, date: today(), amount: -70000, categoryId: c.id, payeeName: "Grocer" });
    await scanAnomalies(A.ctx, {});
    await scanAnomalies(B.ctx, {});
    const [alert] = await listAnomalies(A.ctx, {});
    expect(await listAnomalies(B.ctx, {})).toHaveLength(0);
    await expect(dismissAnomaly(B.ctx, { id: alert.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(markAnomalyExpected(B.ctx, { id: alert.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listAnomalies(A.ctx, {})).toHaveLength(1);
  });
});

describe("jobs", () => {
  it("registers daily duplicate and anomaly scans", () => {
    registerIntelJobs();
    const jobs = listJobs();
    expect(jobs.find((j) => j.name === "duplicates.scan")?.cron).toBeTruthy();
    expect(jobs.find((j) => j.name === "anomalies.scan")?.cron).toBeTruthy();
  });
});
