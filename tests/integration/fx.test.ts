import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { fxRate } from "@/db/schema/money";
import { resolveRate } from "@/server/fx-lookup";
import { ForbiddenError, ValidationError } from "@/server/errors";
import type { FxLatest, FxRateProvider } from "@/server/providers/fx";
import { createAccount } from "@/server/services/accounts";
import { listCurrencies, listRates, refreshRates, setFxProvider, setManualRate } from "@/server/services/fx";
import { db, makeUser } from "./helpers";

const DATE = "2026-11-02";

function provider(rates: Record<string, string>, date = DATE): FxRateProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "test-provider",
    calls,
    async fetchLatest(base: string): Promise<FxLatest> {
      calls.push(base);
      return { date, rates };
    },
  };
}

beforeEach(async () => {
  await db.delete(fxRate);
});

describe("refreshRates", () => {
  it("stores both directions per household currency and is idempotent", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Dubai", type: "bank", currency: "AED" });
    await createAccount(ctx, { name: "Berlin", type: "bank", currency: "EUR" });
    await createAccount(ctx, { name: "Home", type: "bank", currency: "USD" });
    const p = provider({ USD: "1", AED: "3.6725", EUR: "0.9" });
    setFxProvider(p);

    const first = await refreshRates(ctx, {});
    expect(first).toEqual({ date: DATE, provider: "test-provider", changed: 4, missing: [] });
    expect(p.calls).toEqual(["USD"]);

    const rows = await db.select().from(fxRate).where(eq(fxRate.date, DATE));
    expect(rows).toHaveLength(4);
    const usdAed = rows.find((r) => r.from === "USD" && r.to === "AED")!;
    expect(Number(usdAed.rate)).toBeCloseTo(3.6725, 10);
    const aedUsd = rows.find((r) => r.from === "AED" && r.to === "USD")!;
    expect(Number(aedUsd.rate)).toBeCloseTo(1 / 3.6725, 10);
    expect(aedUsd.source).toBe("auto");

    const second = await refreshRates(ctx, {});
    expect(second.changed).toBe(0);
  });

  it("updates auto rows when the provider rate changes", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Dubai", type: "bank", currency: "AED" });
    setFxProvider(provider({ AED: "3.6725" }));
    await refreshRates(ctx, {});
    setFxProvider(provider({ AED: "3.7" }));
    const again = await refreshRates(ctx, {});
    expect(again.changed).toBe(2);
    const [row] = await db
      .select()
      .from(fxRate)
      .where(and(eq(fxRate.date, DATE), eq(fxRate.from, "USD"), eq(fxRate.to, "AED")));
    expect(Number(row.rate)).toBeCloseTo(3.7, 10);
  });

  it("reports household currencies the provider does not quote", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Kuwait", type: "bank", currency: "KWD" });
    await createAccount(ctx, { name: "Dubai", type: "bank", currency: "AED" });
    setFxProvider(provider({ AED: "3.6725" }));
    const res = await refreshRates(ctx, {});
    expect(res.missing).toEqual(["KWD"]);
    expect(res.changed).toBe(2);
  });

  it("never overwrites a household manual rate; refresh only writes global rows", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Berlin", type: "bank", currency: "EUR" });
    setFxProvider(provider({ EUR: "0.9" }));
    await refreshRates(ctx, {});

    const manual = await setManualRate(ctx, { date: DATE, from: "EUR", to: "USD", rate: "1.2" });
    expect(manual.source).toBe("manual");

    setFxProvider(provider({ EUR: "0.85" }));
    const again = await refreshRates(ctx, {});
    expect(again.changed).toBe(2); // global rows update; the household override is a separate row

    const [row] = await db
      .select()
      .from(fxRate)
      .where(and(eq(fxRate.date, DATE), eq(fxRate.from, "EUR"), eq(fxRate.to, "USD"), eq(fxRate.householdId, ctx.householdId)));
    expect(Number(row.rate)).toBeCloseTo(1.2, 10);
    expect(row.source).toBe("manual");
    const globals = await db.select().from(fxRate).where(isNull(fxRate.householdId));
    expect(globals).toHaveLength(2);
    expect(globals.every((g) => g.source === "auto")).toBe(true);
  });

  it("viewer cannot refresh", async () => {
    const { ctx } = await makeUser();
    setFxProvider(provider({}));
    await expect(refreshRates({ ...ctx, role: "viewer" }, {})).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("setManualRate", () => {
  it("only owner or admin may set a manual rate", async () => {
    const { ctx } = await makeUser();
    await expect(
      setManualRate({ ...ctx, role: "member" }, { date: DATE, from: "EUR", to: "USD", rate: "1.1" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("rejects same-currency pairs, zero rates, and unknown currencies", async () => {
    const { ctx } = await makeUser();
    await expect(setManualRate(ctx, { date: DATE, from: "USD", to: "USD", rate: "1" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(setManualRate(ctx, { date: DATE, from: "EUR", to: "USD", rate: "0" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(setManualRate(ctx, { date: DATE, from: "EUR", to: "XXX", rate: "1" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(setManualRate(ctx, { date: DATE, from: "EUR", to: "USD", rate: "-1" })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});

describe("listRates", () => {
  it("filters by pair and date range", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Dubai", type: "bank", currency: "AED" });
    setFxProvider(provider({ AED: "3.6725" }));
    await refreshRates(ctx, {});

    const hit = await listRates(ctx, { from: "USD", to: "AED" });
    expect(hit).toHaveLength(1);
    expect(hit[0].date).toBe(DATE);

    expect(await listRates(ctx, { from: "USD", to: "AED", dateFrom: "2026-12-01" })).toHaveLength(0);
    expect(await listRates(ctx, { from: "USD", to: "AED", dateTo: "2026-11-01" })).toHaveLength(0);
  });
});

describe("household manual rates", () => {
  it("are tenant-isolated and win over global rows for the same date", async () => {
    const a = await makeUser({ baseCurrency: "USD" });
    const b = await makeUser({ baseCurrency: "USD" });
    await createAccount(a.ctx, { name: "Berlin", type: "bank", currency: "EUR" });
    setFxProvider(provider({ EUR: "0.9" }));
    await refreshRates(a.ctx, {});

    await setManualRate(a.ctx, { date: DATE, from: "EUR", to: "USD", rate: "1.5" });
    // Re-setting updates in place (one row per household/date/pair).
    await setManualRate(a.ctx, { date: DATE, from: "EUR", to: "USD", rate: "1.6" });
    await setManualRate(b.ctx, { date: DATE, from: "EUR", to: "USD", rate: "1.7" });

    const rate = (householdId: string | undefined) =>
      db.transaction((tx) => resolveRate(tx, { from: "EUR", to: "USD", date: DATE, householdId }));
    expect(Number((await rate(a.ctx.householdId)).rate)).toBeCloseTo(1.6, 10);
    expect(Number((await rate(b.ctx.householdId)).rate)).toBeCloseTo(1.7, 10);
    expect(Number((await rate(undefined)).rate)).toBeCloseTo(1 / 0.9, 6); // global untouched

    const listA = await listRates(a.ctx, { from: "EUR", to: "USD" });
    expect(listA).toHaveLength(1);
    expect(Number(listA[0].rate)).toBeCloseTo(1.6, 10);
    expect(listA[0].source).toBe("manual");

    const c = await makeUser({ baseCurrency: "USD" });
    const listC = await listRates(c.ctx, { from: "EUR", to: "USD" });
    expect(listC).toHaveLength(1);
    expect(listC[0].source).toBe("auto");

    const rows = await db.select().from(fxRate).where(and(eq(fxRate.from, "EUR"), eq(fxRate.to, "USD")));
    expect(rows).toHaveLength(3); // global + A + B
  });
});

describe("listCurrencies", () => {
  it("returns seeded currencies with decimals", async () => {
    const { ctx } = await makeUser();
    const rows = await listCurrencies(ctx, {});
    expect(rows.find((c) => c.code === "JPY")?.decimals).toBe(0);
    expect(rows.find((c) => c.code === "KWD")?.decimals).toBe(3);
    expect(rows.find((c) => c.code === "USD")?.decimals).toBe(2);
  });
});
