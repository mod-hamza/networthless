import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { account } from "@/db/schema/accounts";
import { changeRecord } from "@/db/schema/audit";
import { fxRate } from "@/db/schema/money";
import { assetValue, holding, pricePoint } from "@/db/schema/planning";
import { transaction } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import {
  archiveAccount,
  createAccount,
  deleteAccount,
  getAccount,
  getAccountBalances,
  listAccounts,
  netWorth,
  updateAccount,
} from "@/server/services/accounts";
import { db, makeUser } from "./helpers";

// Lets one test pass the permission hook for the agent actor. Default: agent denied (Phase 0 stub).
const perm = vi.hoisted(() => ({ allowAgent: false }));
vi.mock("@/server/permissions", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/permissions")>();
  return {
    ...real,
    checkPermission: (ctx: Context, action: string) => {
      if (perm.allowAgent && ctx.actor === "agent") return undefined;
      return real.checkPermission(ctx, action);
    },
  };
});

beforeEach(async () => {
  perm.allowAgent = false;
  await db.delete(fxRate);
});

async function addTx(
  householdId: string,
  accountId: string,
  currency: string,
  amount: bigint,
  status: "draft" | "pending" | "cleared",
  deleted = false,
) {
  await db.insert(transaction).values({
    householdId,
    accountId,
    date: "2026-01-15",
    amount,
    currency,
    amountBase: amount,
    type: amount < 0n ? "expense" : "income",
    status,
    deletedAt: deleted ? new Date() : null,
  });
}

describe("account CRUD", () => {
  it("creates an account with normalized currency and minor-unit opening balance", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Checking", type: "bank", currency: "usd", openingBalance: "12.34" });
    expect(a.currency).toBe("USD");
    expect(a.openingBalance).toBe(1234n);
    expect(a.agentVisible).toBe(true);
    expect(a.includeInNetWorth).toBe(true);
    expect(a.archived).toBe(false);
  });

  it("uses currency decimals for minor units (JPY has 0)", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Tokyo", type: "bank", currency: "JPY", openingBalance: "1500" });
    expect(a.openingBalance).toBe(1500n);
  });

  it("rejects an unknown currency", async () => {
    const { ctx } = await makeUser();
    await expect(createAccount(ctx, { name: "X", type: "bank", currency: "XXX" })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("rejects credit-card fields on a bank account", async () => {
    const { ctx } = await makeUser();
    await expect(
      createAccount(ctx, { name: "Bank", type: "bank", currency: "USD", creditLimit: "100" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("stores credit card detail with minor-unit limit", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, {
      name: "Visa",
      type: "credit_card",
      currency: "USD",
      creditLimit: "5000",
      statementDay: 5,
      dueDay: 25,
      apr: "24.99",
    });
    expect(a.creditLimit).toBe(500000n);
    expect(a.statementDay).toBe(5);
    expect(a.dueDay).toBe(25);
    expect(a.apr).toBe("24.9900");
  });

  it("updates fields and records a change per write", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Visa", type: "credit_card", currency: "USD" });
    const u = await updateAccount(ctx, { id: a.id, name: "Visa Gold", openingBalance: "-50" });
    expect(u.name).toBe("Visa Gold");
    expect(u.openingBalance).toBe(-5000n);

    const records = await db
      .select()
      .from(changeRecord)
      .where(and(eq(changeRecord.entity, "account"), eq(changeRecord.entityId, a.id)));
    expect(records).toHaveLength(2);
  });

  it("archives and hides the account unless includeArchived", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Old", type: "cash", currency: "USD" });
    await archiveAccount(ctx, { id: a.id });
    expect((await listAccounts(ctx, {})).map((x) => x.id)).not.toContain(a.id);
    expect((await listAccounts(ctx, { includeArchived: true })).map((x) => x.id)).toContain(a.id);
    const restored = await archiveAccount(ctx, { id: a.id, archived: false });
    expect(restored.archived).toBe(false);
  });

  it("soft deletes: hidden from reads, row kept with deleted_at", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Gone", type: "cash", currency: "USD" });
    await deleteAccount(ctx, { id: a.id });
    await expect(getAccount(ctx, { id: a.id })).rejects.toBeInstanceOf(NotFoundError);
    const [row] = await db.select().from(account).where(eq(account.id, a.id));
    expect(row.deletedAt).not.toBeNull();
  });

  it("viewer cannot create accounts", async () => {
    const { ctx } = await makeUser();
    await expect(createAccount({ ...ctx, role: "viewer" }, { name: "X", type: "cash", currency: "USD" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("balances", () => {
  it("cleared = opening + cleared txns; available adds pending; draft and deleted excluded", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Bank", type: "bank", currency: "USD", openingBalance: "100.00" });
    await addTx(ctx.householdId, a.id, "USD", -2500n, "cleared");
    await addTx(ctx.householdId, a.id, "USD", -1000n, "pending");
    await addTx(ctx.householdId, a.id, "USD", -700n, "draft");
    await addTx(ctx.householdId, a.id, "USD", -999n, "cleared", true);

    const { accounts } = await getAccountBalances(ctx, {});
    const row = accounts.find((x) => x.id === a.id)!;
    expect(row.clearedMinor).toBe("7500");
    expect(row.availableMinor).toBe("6500");
    expect(row.baseAvailableMinor).toBe("6500");
  });

  it("values investment accounts from holdings times latest price", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Broker", type: "investment", currency: "USD" });
    const [h] = await db
      .insert(holding)
      .values({ householdId: ctx.householdId, accountId: a.id, assetName: "ETF", currency: "USD", quantity: "2.5" })
      .returning();
    await db.insert(pricePoint).values([
      { householdId: ctx.householdId, holdingId: h.id, date: "2026-01-01", price: "90", currency: "USD" },
      { householdId: ctx.householdId, holdingId: h.id, date: "2026-02-01", price: "100", currency: "USD" },
    ]);
    // Unpriced holding: counted, not valued.
    await db
      .insert(holding)
      .values({ householdId: ctx.householdId, accountId: a.id, assetName: "No price", currency: "USD", quantity: "3" });

    const { accounts } = await getAccountBalances(ctx, {});
    const row = accounts.find((x) => x.id === a.id)!;
    expect(row.availableMinor).toBe("25000");
    expect(row.unvaluedHoldings).toBe(1);
  });

  it("values asset accounts from latest asset_value", async () => {
    const { ctx } = await makeUser();
    const a = await createAccount(ctx, { name: "Flat", type: "asset", currency: "USD" });
    await db.insert(assetValue).values([
      { householdId: ctx.householdId, accountId: a.id, date: "2026-01-01", value: 500000n, currency: "USD" },
      { householdId: ctx.householdId, accountId: a.id, date: "2026-03-01", value: 600000n, currency: "USD" },
    ]);
    const { accounts } = await getAccountBalances(ctx, {});
    expect(accounts.find((x) => x.id === a.id)!.availableMinor).toBe("600000");
  });

  it("net worth nets liabilities, converts foreign balances, skips excluded and archived", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Checking", type: "bank", currency: "USD", openingBalance: "1000" });
    await createAccount(ctx, { name: "Card", type: "credit_card", currency: "USD", openingBalance: "-300" });
    await createAccount(ctx, { name: "Berlin", type: "bank", currency: "EUR", openingBalance: "100" });
    await createAccount(ctx, { name: "Car loan", type: "loan", currency: "USD", openingBalance: "-500", includeInNetWorth: false });
    const old = await createAccount(ctx, { name: "Old", type: "bank", currency: "USD", openingBalance: "50" });
    await archiveAccount(ctx, { id: old.id });
    await db.insert(fxRate).values({ date: "2026-02-01", from: "EUR", to: "USD", rate: "1.1", source: "auto" });

    const nw = await netWorth(ctx, {});
    // assets: 1000 + 100 EUR * 1.1 = 1110.00 ; liabilities: -300 ; net: 810.00
    expect(nw.assets).toBe("111000");
    expect(nw.liabilities).toBe("-30000");
    expect(nw.netWorth).toBe("81000");
    expect(nw.missingRates).toEqual([]);
  });

  it("reports currencies with no FX rate as missing instead of guessing", async () => {
    const { ctx } = await makeUser({ baseCurrency: "USD" });
    await createAccount(ctx, { name: "Riyal", type: "bank", currency: "SAR", openingBalance: "100" });
    const nw = await netWorth(ctx, {});
    expect(nw.missingRates).toEqual(["SAR"]);
    expect(nw.assets).toBe("0");
  });
});

describe("tenant isolation", () => {
  it("household B cannot read, update, delete, or fund from household A accounts", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const acct = await createAccount(a.ctx, { name: "A bank", type: "bank", currency: "USD", openingBalance: "5" });

    await expect(getAccount(b.ctx, { id: acct.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateAccount(b.ctx, { id: acct.id, name: "hijack" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteAccount(b.ctx, { id: acct.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveAccount(b.ctx, { id: acct.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      createAccount(b.ctx, { name: "Loan", type: "loan", currency: "USD", loanFundingAccountId: acct.id }),
    ).rejects.toBeInstanceOf(NotFoundError);

    expect((await listAccounts(b.ctx, { includeArchived: true })).map((x) => x.id)).not.toContain(acct.id);
    expect((await getAccountBalances(b.ctx, { includeArchived: true })).accounts.map((x) => x.id)).not.toContain(acct.id);
    expect((await netWorth(b.ctx, {})).assets).toBe("0");

    const still = await getAccount(a.ctx, { id: acct.id });
    expect(still.name).toBe("A bank");
  });
});

describe("agent visibility", () => {
  it("agent actor is denied by the permission stub by default", async () => {
    const { ctx } = await makeUser();
    await expect(listAccounts({ ...ctx, actor: "agent" }, {})).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("agent reads exclude agent_visible=false accounts; user still sees them", async () => {
    const { ctx } = await makeUser();
    const visible = await createAccount(ctx, { name: "Visible", type: "bank", currency: "USD", openingBalance: "10" });
    const hidden = await createAccount(ctx, {
      name: "Hidden",
      type: "bank",
      currency: "USD",
      openingBalance: "999",
      agentVisible: false,
    });
    const agent: Context = { ...ctx, actor: "agent" };
    perm.allowAgent = true;

    expect((await listAccounts(agent, { includeArchived: true })).map((x) => x.id)).toEqual([visible.id]);
    await expect(getAccount(agent, { id: hidden.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await getAccountBalances(agent, { includeArchived: true })).accounts.map((x) => x.id)).toEqual([visible.id]);
    expect((await netWorth(agent, {})).assets).toBe("1000");

    expect((await listAccounts(ctx, {})).map((x) => x.id)).toContain(hidden.id);
  });
});
