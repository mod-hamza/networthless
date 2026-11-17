import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { fxRate } from "@/db/schema/money";
import { ForbiddenError, ValidationError } from "@/server/errors";
import type { FxLatest, FxRateProvider } from "@/server/providers/fx";
import { createAccount } from "@/server/services/accounts";
import { listRates, refreshRates, setFxProvider, setManualRate } from "@/server/services/fx";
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

  it("never overwrites a manual rate", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Berlin", type: "bank", currency: "EUR" });
    setFxProvider(provider({ EUR: "0.9" }));
    await refreshRates(ctx, {});

    const manual = await setManualRate(ctx, { date: DATE, from: "EUR", to: "USD", rate: "1.2" });
    expect(manual.source).toBe("manual");

    setFxProvider(provider({ EUR: "0.85" }));
    const again = await refreshRates(ctx, {});
    expect(again.changed).toBe(1); // only USD->EUR; EUR->USD is manual

    const [row] = await db
      .select()
      .from(fxRate)
      .where(and(eq(fxRate.date, DATE), eq(fxRate.from, "EUR"), eq(fxRate.to, "USD")));
    expect(Number(row.rate)).toBeCloseTo(1.2, 10);
    expect(row.source).toBe("manual");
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
