import Decimal from "decimal.js";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { currency as currencyTable } from "@/db/schema/money";
import { assetValue, holding, pricePoint } from "@/db/schema/planning";
import { todayInTz } from "@/lib/dates";
import { diffDays } from "@/lib/engine/cal";
import { toMinor } from "@/lib/money";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { householdInfo } from "./networth";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const DECIMAL = z.string().trim().regex(/^\d{1,24}(\.\d{1,12})?$/, "Enter a number like 12.5");
const NAME = z.string().trim().min(1, "Name is required").max(80);
const CODE = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code");
export const DEFAULT_STALE_DAYS = 7;

const visibleHolding = (ctx: Context, id?: string) =>
  and(eq(holding.householdId, ctx.householdId), isNull(holding.deletedAt), id ? eq(holding.id, id) : undefined);

async function loadHolding(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx.select().from(holding).where(visibleHolding(ctx, id));
  if (!row) throw new NotFoundError("Holding not found");
  return row;
}

async function loadAccount(tx: Tx, ctx: Context, id: string) {
  const [a] = await tx
    .select()
    .from(account)
    .where(and(eq(account.id, id), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!a) throw new NotFoundError("Account not found");
  return a;
}

async function decimalsOf(tx: Tx, code: string): Promise<number> {
  const [c] = await tx.select({ d: currencyTable.decimals }).from(currencyTable).where(eq(currencyTable.code, code));
  if (!c) throw new ValidationError("Unknown currency");
  return c.d;
}

export const createHolding = defineService({
  name: "holding.create",
  action: "holding.create",
  write: true,
  input: z.object({
    accountId: z.uuid(),
    assetName: NAME,
    symbol: z.string().trim().max(20).nullish(),
    quantity: DECIMAL,
    currency: CODE.optional(),
    precision: z.number().int().min(0).max(8).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const acct = await loadAccount(tx, ctx, input.accountId);
    if (acct.type !== "investment" && acct.type !== "crypto") {
      throw new ValidationError("Holdings belong to investment or crypto accounts");
    }
    const cur = input.currency ?? acct.currency;
    await decimalsOf(tx, cur);
    const [row] = await tx
      .insert(holding)
      .values({
        householdId: ctx.householdId,
        accountId: acct.id,
        assetName: input.assetName,
        symbol: input.symbol ?? null,
        quantity: input.quantity,
        currency: cur,
        precision: input.precision ?? 2,
      })
      .returning();
    await record("holding", row!.id, "create", null, row);
    return row!;
  },
});

export const updateHolding = defineService({
  name: "holding.update",
  action: "holding.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    assetName: NAME.optional(),
    symbol: z.string().trim().max(20).nullish(),
    quantity: DECIMAL.optional(),
    precision: z.number().int().min(0).max(8).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadHolding(tx, ctx, input.id);
    const { id, ...rest } = input;
    const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (Object.keys(patch).length === 0) return before;
    const [after] = await tx.update(holding).set(patch).where(visibleHolding(ctx, id)).returning();
    await record("holding", id, "update", before, after);
    return after!;
  },
});

export const deleteHolding = defineService({
  name: "holding.delete",
  action: "holding.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadHolding(tx, ctx, input.id);
    const [after] = await tx.update(holding).set({ deletedAt: new Date() }).where(visibleHolding(ctx, input.id)).returning();
    await record("holding", input.id, "delete", before, after);
    return after!;
  },
});

export type HoldingView = typeof holding.$inferSelect & {
  accountName: string;
  latestPrice: string | null;
  priceDate: string | null;
  /** quantity x latest price in the holding currency, minor units. null when never priced. */
  valueMinor: bigint | null;
  currencyDecimals: number;
  /** True when never priced or the last price is older than staleDays. */
  stale: boolean;
  daysSincePrice: number | null;
};

export const listHoldings = defineService({
  name: "holding.list",
  action: "holding.read",
  write: false,
  input: z.object({
    accountId: z.uuid().optional(),
    staleDays: z.number().int().min(1).max(365).default(DEFAULT_STALE_DAYS),
    today: ISO_DATE.optional(),
  }),
  async handler(ctx, input, tx): Promise<HoldingView[]> {
    const today = input.today ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const rows = await tx
      .select({ h: holding, accountName: account.name, decimals: currencyTable.decimals })
      .from(holding)
      .innerJoin(account, and(eq(account.id, holding.accountId), eq(account.householdId, ctx.householdId)))
      .innerJoin(currencyTable, eq(currencyTable.code, holding.currency))
      .where(and(visibleHolding(ctx), input.accountId ? eq(holding.accountId, input.accountId) : undefined))
      .orderBy(asc(account.name), asc(holding.assetName), asc(holding.id));
    const ids = rows.map((r) => r.h.id);
    const latest = new Map<string, { price: string; date: string }>();
    if (ids.length > 0) {
      const prices = await tx
        .selectDistinctOn([pricePoint.holdingId], { holdingId: pricePoint.holdingId, price: pricePoint.price, date: pricePoint.date })
        .from(pricePoint)
        .where(and(eq(pricePoint.householdId, ctx.householdId), inArray(pricePoint.holdingId, ids)))
        .orderBy(pricePoint.holdingId, desc(pricePoint.date));
      for (const p of prices) latest.set(p.holdingId, { price: p.price, date: p.date });
    }
    return rows.map(({ h, accountName, decimals }) => {
      const p = latest.get(h.id);
      const days = p ? diffDays(today, p.date) : null;
      return {
        ...h,
        accountName,
        latestPrice: p?.price ?? null,
        priceDate: p?.date ?? null,
        valueMinor: p ? toMinor(new Decimal(h.quantity).mul(p.price).toString(), decimals) : null,
        currencyDecimals: decimals,
        stale: days === null || days > input.staleDays,
        daysSincePrice: days,
      };
    });
  },
});

/** One price per holding per day: a second entry for the same day replaces the first. */
export const addPricePoint = defineService({
  name: "holding.addPricePoint",
  action: "holding.update",
  write: true,
  input: z.object({
    holdingId: z.uuid(),
    price: DECIMAL,
    date: ISO_DATE.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const h = await loadHolding(tx, ctx, input.holdingId);
    const date = input.date ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const [before] = await tx
      .select()
      .from(pricePoint)
      .where(and(eq(pricePoint.householdId, ctx.householdId), eq(pricePoint.holdingId, h.id), eq(pricePoint.date, date)));
    const [row] = await tx
      .insert(pricePoint)
      .values({ householdId: ctx.householdId, holdingId: h.id, date, price: input.price, currency: h.currency })
      .onConflictDoUpdate({
        target: [pricePoint.holdingId, pricePoint.date],
        set: { price: input.price, currency: h.currency },
      })
      .returning();
    await record("price_point", row!.id, before ? "update" : "create", before ?? null, row);
    return row!;
  },
});

export const listPricePoints = defineService({
  name: "holding.listPricePoints",
  action: "holding.read",
  write: false,
  input: z.object({ holdingId: z.uuid(), limit: z.number().int().min(1).max(1000).default(120) }),
  async handler(ctx, input, tx) {
    await loadHolding(tx, ctx, input.holdingId);
    return tx
      .select()
      .from(pricePoint)
      .where(and(eq(pricePoint.householdId, ctx.householdId), eq(pricePoint.holdingId, input.holdingId)))
      .orderBy(desc(pricePoint.date))
      .limit(input.limit);
  },
});

/** Dated manual value for an `asset` account (property, vehicle, ...). Same day replaces. */
export const addAssetValue = defineService({
  name: "assetValue.add",
  action: "holding.update",
  write: true,
  input: z.object({
    accountId: z.uuid(),
    value: z.coerce.bigint().refine((v) => v >= 0n, "Value cannot be negative"),
    date: ISO_DATE.optional(),
    note: z.string().trim().max(200).nullish(),
  }),
  async handler(ctx, input, tx, { record }) {
    const acct = await loadAccount(tx, ctx, input.accountId);
    if (acct.type !== "asset") throw new ValidationError("Manual values belong to asset accounts");
    const date = input.date ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const [before] = await tx
      .select()
      .from(assetValue)
      .where(and(eq(assetValue.householdId, ctx.householdId), eq(assetValue.accountId, acct.id), eq(assetValue.date, date)));
    const [row] = await tx
      .insert(assetValue)
      .values({
        householdId: ctx.householdId,
        accountId: acct.id,
        date,
        value: input.value,
        currency: acct.currency,
        note: input.note ?? null,
      })
      .onConflictDoUpdate({
        target: [assetValue.accountId, assetValue.date],
        set: { value: input.value, note: input.note ?? null },
      })
      .returning();
    await record("asset_value", row!.id, before ? "update" : "create", before ?? null, row);
    return row!;
  },
});

export const listAssetValues = defineService({
  name: "assetValue.list",
  action: "holding.read",
  write: false,
  input: z.object({ accountId: z.uuid().optional(), limit: z.number().int().min(1).max(1000).default(120) }),
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(assetValue)
      .where(
        and(
          eq(assetValue.householdId, ctx.householdId),
          input.accountId ? eq(assetValue.accountId, input.accountId) : undefined,
          sql`exists (select 1 from account a where a.id = ${assetValue.accountId} and a.household_id = ${ctx.householdId} and a.deleted_at is null)`,
        ),
      )
      .orderBy(desc(assetValue.date))
      .limit(input.limit);
  },
});

export type AssetAccountView = {
  accountId: string;
  name: string;
  currency: string;
  decimals: number;
  valueMinor: bigint | null;
  valueDate: string | null;
};

/** Asset accounts with their latest manual value. */
export const listAssetAccounts = defineService({
  name: "assetValue.listAccounts",
  action: "holding.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx): Promise<AssetAccountView[]> {
    const rows = await tx
      .select({ id: account.id, name: account.name, currency: account.currency, decimals: currencyTable.decimals })
      .from(account)
      .innerJoin(currencyTable, eq(currencyTable.code, account.currency))
      .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt), eq(account.archived, false), eq(account.type, "asset")))
      .orderBy(asc(account.sortOrder), asc(account.name));
    const ids = rows.map((r) => r.id);
    const latest = new Map<string, { value: bigint; date: string }>();
    if (ids.length > 0) {
      const vals = await tx
        .selectDistinctOn([assetValue.accountId], { accountId: assetValue.accountId, value: assetValue.value, date: assetValue.date })
        .from(assetValue)
        .where(and(eq(assetValue.householdId, ctx.householdId), inArray(assetValue.accountId, ids)))
        .orderBy(assetValue.accountId, desc(assetValue.date));
      for (const v of vals) latest.set(v.accountId, { value: v.value, date: v.date });
    }
    return rows.map((r) => ({
      accountId: r.id,
      name: r.name,
      currency: r.currency,
      decimals: r.decimals,
      valueMinor: latest.get(r.id)?.value ?? null,
      valueDate: latest.get(r.id)?.date ?? null,
    }));
  },
});
