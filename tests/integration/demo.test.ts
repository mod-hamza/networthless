import { and, count, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { household, session } from "@/db/schema/identity";
import { transaction } from "@/db/schema/transactions";
import { ConflictError } from "@/server/errors";
import { createAccount } from "@/server/services/accounts";
import { resolveSession } from "@/server/services/auth";
import { enterDemo, exitDemo, isDemoHousehold, purgeDemo } from "@/server/services/demo";
import { exportFullJson, exportTransactionsCsv } from "@/server/services/export";
import { createTransaction } from "@/server/services/transactions";
import { getOnboardingState, saveHouseholdSettings } from "@/server/services/onboarding";

describe("demo mode", () => {
  it("seeds a separate household, leaves the real one alone, and purges only the demo", async () => {
    const { ctx, token } = await makeUser();
    const real = ctx.householdId;
    const realAcct = await createAccount(ctx, { name: "Real checking", type: "bank", currency: "USD", openingBalance: "100.00" });
    await createTransaction(ctx, { accountId: realAcct.id, date: "2026-01-05", amount: -500n, categoryId: null });

    const r = await enterDemo(ctx);
    expect(r.created).toBe(true);
    expect(r.householdId).not.toBe(real);

    // session now points at the demo household
    const demoCtx = (await resolveSession(token))!;
    expect(demoCtx.householdId).toBe(r.householdId);
    expect(await isDemoHousehold(demoCtx)).toBe(true);
    expect(await isDemoHousehold({ userId: ctx.userId, householdId: real })).toBe(false);
    expect((await getOnboardingState(demoCtx, {})).completed).toBe(true);

    // seeded data
    const demoId = r.householdId;
    const [{ n: accts }] = await db.select({ n: count() }).from(account).where(eq(account.householdId, demoId));
    expect(accts).toBe(5);
    const [{ n: txs }] = await db.select({ n: count() }).from(transaction).where(eq(transaction.householdId, demoId));
    expect(txs).toBeGreaterThan(100);
    const [{ n: notFlagged }] = await db
      .select({ n: count() })
      .from(transaction)
      .where(and(eq(transaction.householdId, demoId), eq(transaction.isDemo, false)));
    expect(notFlagged).toBe(0);
    const currencies = await db.selectDistinct({ c: account.currency }).from(account).where(eq(account.householdId, demoId));
    expect(currencies.length).toBe(3);

    // real household untouched
    const [{ n: realAccts }] = await db.select({ n: count() }).from(account).where(eq(account.householdId, real));
    const [{ n: realTxs }] = await db.select({ n: count() }).from(transaction).where(eq(transaction.householdId, real));
    expect(realAccts).toBe(1);
    expect(realTxs).toBe(1);

    // entering again reuses the same demo household
    await exitDemo(demoCtx);
    expect((await resolveSession(token))!.householdId).toBe(real);
    const again = await enterDemo((await resolveSession(token))!);
    expect(again).toEqual({ householdId: demoId, created: false });
    await exitDemo((await resolveSession(token))!);

    // real exports exclude demo
    const realCtx = (await resolveSession(token))!;
    const csv = await exportTransactionsCsv(realCtx, {});
    expect(JSON.stringify(csv)).not.toContain("Pixel Electronics");
    const full = await exportFullJson(realCtx, {});
    expect(JSON.stringify(full)).not.toContain("Everyday Bank");
    expect(JSON.stringify(full)).toContain("Real checking");

    // purge removes only demo
    const purged = await purgeDemo(realCtx);
    expect(purged.purged).toBe(true);
    expect(await db.select().from(household).where(eq(household.id, demoId))).toHaveLength(0);
    expect(await db.select().from(account).where(eq(account.householdId, demoId))).toHaveLength(0);
    expect(await db.select().from(transaction).where(eq(transaction.householdId, demoId))).toHaveLength(0);
    const [{ n: realAfter }] = await db.select({ n: count() }).from(transaction).where(eq(transaction.householdId, real));
    expect(realAfter).toBe(1);
    expect(await db.select().from(session).where(eq(session.householdId, demoId))).toHaveLength(0);
    expect((await purgeDemo(realCtx)).purged).toBe(false);
  }, 180_000);

  it("blocks base currency change once transactions exist", async () => {
    const { ctx } = await makeUser();
    await saveHouseholdSettings(ctx, { baseCurrency: "EUR" }); // no transactions yet: allowed
    const a = await createAccount(ctx, { name: "Main", type: "bank", currency: "EUR" });
    await createTransaction(ctx, { accountId: a.id, date: "2026-01-05", amount: -100n, categoryId: null });
    await expect(saveHouseholdSettings(ctx, { baseCurrency: "USD" })).rejects.toBeInstanceOf(ConflictError);
    await saveHouseholdSettings(ctx, { name: "Renamed" }); // other fields still fine
  });
});
