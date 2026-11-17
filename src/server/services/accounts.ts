import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { ACCOUNT_TYPES, LIABILITY_ACCOUNT_TYPES, MIN_PAYMENT_RULES, account, type AccountType } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { convert, toMinor } from "@/lib/money";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

const VALUED_BY_HOLDINGS: readonly AccountType[] = ["investment", "crypto"];
const LOAN_TYPES: readonly AccountType[] = ["loan", "mortgage"];
const APR_TYPES: readonly AccountType[] = ["credit_card", "loan", "mortgage"];
const CARD_TYPES: readonly AccountType[] = ["credit_card"];

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const UNSIGNED_AMOUNT = z.string().trim().regex(/^\d{1,15}(\.\d{1,18})?$/, "Enter a positive amount like 12.34");
const SIGNED_AMOUNT = z.string().trim().regex(/^-?\d{1,15}(\.\d{1,18})?$/, "Enter an amount like 12.34 or -12.34");
const APR = z.string().trim().regex(/^\d{1,5}(\.\d{1,4})?$/, "APR as a percent, like 19.99");
const DAY = z.number().int().min(1).max(31);
const NAME = z.string().trim().min(1, "Name is required").max(80);

const DETAILS = {
  institution: z.string().trim().min(1).max(80).nullish(),
  color: z.string().trim().max(32).nullish(),
  icon: z.string().trim().max(40).nullish(),
  sortOrder: z.number().int().min(-10000).max(10000).optional(),
  includeInNetWorth: z.boolean().optional(),
  agentVisible: z.boolean().optional(),
  openingBalance: SIGNED_AMOUNT.optional(),
  openingBalanceDate: ISO_DATE.nullish(),
  apr: APR.nullish(),
  loanTermMonths: z.number().int().min(1).max(1200).nullish(),
  loanStartDate: ISO_DATE.nullish(),
  loanPaymentAmount: UNSIGNED_AMOUNT.nullish(),
  loanFundingAccountId: z.uuid().nullish(),
  statementDay: DAY.nullish(),
  dueDay: DAY.nullish(),
  creditLimit: UNSIGNED_AMOUNT.nullish(),
  minPaymentRule: z.enum(MIN_PAYMENT_RULES).nullish(),
  minPaymentValue: UNSIGNED_AMOUNT.nullish(),
};

const createAccountInput = z.object({
  name: NAME,
  type: z.enum(ACCOUNT_TYPES),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code"),
  ...DETAILS,
});

const updateAccountInput = z.object({
  id: z.uuid(),
  name: NAME.optional(),
  ...DETAILS,
});

/** Detail fields that only apply to some account types. Null/undefined always allowed (clears). */
const DETAIL_TYPES: Partial<Record<keyof typeof DETAILS, readonly AccountType[]>> = {
  apr: APR_TYPES,
  loanTermMonths: LOAN_TYPES,
  loanStartDate: LOAN_TYPES,
  loanPaymentAmount: LOAN_TYPES,
  loanFundingAccountId: LOAN_TYPES,
  statementDay: CARD_TYPES,
  dueDay: CARD_TYPES,
  creditLimit: CARD_TYPES,
  minPaymentRule: CARD_TYPES,
  minPaymentValue: CARD_TYPES,
};

function assertDetailsFit(type: AccountType, input: Record<string, unknown>) {
  for (const [key, allowed] of Object.entries(DETAIL_TYPES)) {
    const v = input[key];
    if (v !== undefined && v !== null && allowed && !allowed.includes(type)) {
      throw new ValidationError(`${key} does not apply to ${type} accounts`);
    }
  }
}

const PASSTHROUGH = [
  "name",
  "institution",
  "color",
  "icon",
  "sortOrder",
  "includeInNetWorth",
  "agentVisible",
  "openingBalanceDate",
  "apr",
  "loanTermMonths",
  "loanStartDate",
  "loanFundingAccountId",
  "statementDay",
  "dueDay",
  "minPaymentRule",
  "minPaymentValue",
] as const;
const MINOR_FIELDS = ["openingBalance", "loanPaymentAmount", "creditLimit"] as const;

/** Map validated input to column values. Money fields convert to minor units of the account currency. */
function toColumns(input: Record<string, unknown>, decimals: number): Partial<typeof account.$inferInsert> {
  const out: Record<string, unknown> = {};
  for (const k of PASSTHROUGH) if (input[k] !== undefined) out[k] = input[k];
  for (const k of MINOR_FIELDS) {
    const v = input[k];
    if (v === undefined) continue;
    out[k] = v === null ? null : toMinor(v as string, decimals);
  }
  return out as Partial<typeof account.$inferInsert>;
}

function visibleWhere(ctx: Context, id?: string): SQL | undefined {
  return and(
    eq(account.householdId, ctx.householdId),
    isNull(account.deletedAt),
    ctx.actor === "agent" ? eq(account.agentVisible, true) : undefined,
    id ? eq(account.id, id) : undefined,
  );
}

async function loadAccount(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx.select().from(account).where(visibleWhere(ctx, id));
  if (!row) throw new NotFoundError("Account not found");
  return row;
}

async function decimalsFor(tx: Tx, code: string): Promise<number> {
  const [c] = await tx.select({ decimals: currency.decimals }).from(currency).where(eq(currency.code, code));
  if (!c) throw new ValidationError("Unknown currency");
  return c.decimals;
}

async function assertFundingAccount(tx: Tx, ctx: Context, fundingId: string, selfId?: string) {
  if (selfId && fundingId === selfId) throw new ValidationError("An account cannot fund itself");
  const [f] = await tx
    .select({ id: account.id })
    .from(account)
    .where(
      and(eq(account.id, fundingId), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)),
    );
  if (!f) throw new NotFoundError("Funding account not found");
}

export const createAccount = defineService({
  name: "account.create",
  action: "account.create",
  input: createAccountInput,
  write: true,
  async handler(ctx, input, tx, { record }) {
    const decimals = await decimalsFor(tx, input.currency);
    assertDetailsFit(input.type, input);
    if (input.loanFundingAccountId) await assertFundingAccount(tx, ctx, input.loanFundingAccountId);

    const [row] = await tx
      .insert(account)
      .values({
        householdId: ctx.householdId,
        type: input.type,
        currency: input.currency,
        ...toColumns(input, decimals),
      } as typeof account.$inferInsert)
      .returning();
    await record("account", row.id, "create", null, row);
    return row;
  },
});

export const updateAccount = defineService({
  name: "account.update",
  action: "account.update",
  input: updateAccountInput,
  write: true,
  async handler(ctx, input, tx, { record }) {
    // type and currency are fixed at creation; money columns depend on currency.
    const before = await loadAccount(tx, ctx, input.id);
    assertDetailsFit(before.type, input);
    if (input.loanFundingAccountId) await assertFundingAccount(tx, ctx, input.loanFundingAccountId, before.id);

    const { id, ...rest } = input;
    const patch = toColumns(rest, await decimalsFor(tx, before.currency));
    if (Object.keys(patch).length === 0) return before;

    const [after] = await tx.update(account).set(patch).where(visibleWhere(ctx, id)).returning();
    await record("account", id, "update", before, after);
    return after;
  },
});

export const archiveAccount = defineService({
  name: "account.archive",
  action: "account.update",
  input: z.object({ id: z.uuid(), archived: z.boolean().default(true) }),
  write: true,
  async handler(ctx, input, tx, { record }) {
    const before = await loadAccount(tx, ctx, input.id);
    if (before.archived === input.archived) return before;
    const [after] = await tx
      .update(account)
      .set({ archived: input.archived })
      .where(visibleWhere(ctx, input.id))
      .returning();
    await record("account", input.id, "update", before, after);
    return after;
  },
});

/** Soft delete. Rollback restores via change_record. */
export const deleteAccount = defineService({
  name: "account.delete",
  action: "account.delete",
  input: z.object({ id: z.uuid() }),
  write: true,
  async handler(ctx, input, tx, { record }) {
    const before = await loadAccount(tx, ctx, input.id);
    const [after] = await tx
      .update(account)
      .set({ deletedAt: new Date() })
      .where(visibleWhere(ctx, input.id))
      .returning();
    await record("account", input.id, "delete", before, after);
    return after;
  },
});

export const listAccounts = defineService({
  name: "account.list",
  action: "account.read",
  input: z.object({ includeArchived: z.boolean().optional() }),
  write: false,
  async handler(ctx, input, tx) {
    return tx
      .select()
      .from(account)
      .where(and(visibleWhere(ctx), input.includeArchived ? undefined : eq(account.archived, false)))
      .orderBy(asc(account.sortOrder), asc(account.name));
  },
});

export const getAccount = defineService({
  name: "account.get",
  action: "account.read",
  input: z.object({ id: z.uuid() }),
  write: false,
  async handler(ctx, input, tx) {
    return loadAccount(tx, ctx, input.id);
  },
});

type BalanceSqlRow = {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  decimals: number;
  opening_balance: string;
  include_in_net_worth: boolean;
  archived: boolean;
  agent_visible: boolean;
  cleared: string;
  available: string;
  holdings_value: string | null;
  unvalued_holdings: number;
  asset_value: string | null;
  base_rate: string | null;
};

export type AccountBalance = {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  includeInNetWorth: boolean;
  archived: boolean;
  agentVisible: boolean;
  isLiability: boolean;
  /** Minor units in account currency, as strings (bigint). */
  clearedMinor: string;
  availableMinor: string;
  /** Minor units in household base currency; null when no FX rate exists. */
  baseClearedMinor: string | null;
  baseAvailableMinor: string | null;
  /** Holdings that could not be priced or converted (excluded from value). */
  unvaluedHoldings: number;
};

/**
 * One SQL statement for all accounts: transaction sums, holding values, latest asset value,
 * and latest base-currency rate. Investment/crypto value = sum(quantity * latest price).
 * Cleared = opening + cleared txns. Available = opening + pending + cleared txns.
 * Draft and soft-deleted transactions excluded.
 */
async function computeBalances(ctx: Context, tx: Tx, includeArchived: boolean) {
  const [hh] = await tx
    .select({ base: household.baseCurrency, decimals: currency.decimals })
    .from(household)
    .innerJoin(currency, eq(currency.code, household.baseCurrency))
    .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
  if (!hh) throw new NotFoundError("Household not found");

  const hid = ctx.householdId;
  const archivedSql = includeArchived ? sql`` : sql`and a.archived = false`;
  const agentSql = ctx.actor === "agent" ? sql`and a.agent_visible = true` : sql``;

  const result = (await tx.execute(sql`
    with acct as (
      select a.id, a.name, a.type, a.currency, c.decimals, a.opening_balance, a.include_in_net_worth,
             a.archived, a.agent_visible, a.sort_order
      from account a
      join currency c on c.code = a.currency
      where a.household_id = ${hid} and a.deleted_at is null ${archivedSql} ${agentSql}
    ),
    tx_sums as (
      select t.account_id,
             coalesce(sum(t.amount) filter (where t.status = 'cleared'), 0) as cleared,
             coalesce(sum(t.amount), 0) as available
      from transaction t
      where t.household_id = ${hid} and t.deleted_at is null and t.status in ('pending', 'cleared')
      group by t.account_id
    ),
    holdings as (
      select h.account_id,
             sum(h.quantity * lp.price * case when h.currency = acct.currency then 1 else fx.rate end) as value,
             count(*) filter (where lp.price is null or (h.currency <> acct.currency and fx.rate is null)) as unvalued
      from holding h
      join acct on acct.id = h.account_id
      left join lateral (
        select p.price from price_point p where p.holding_id = h.id order by p.date desc limit 1
      ) lp on true
      left join lateral (
        select f.rate from fx_rate f
        where f.from_currency = h.currency and f.to_currency = acct.currency
        order by f.date desc limit 1
      ) fx on true
      where h.household_id = ${hid} and h.deleted_at is null
      group by h.account_id
    ),
    assets as (
      select distinct on (av.account_id) av.account_id, av.value
      from asset_value av
      join acct on acct.id = av.account_id and av.currency = acct.currency
      where av.household_id = ${hid}
      order by av.account_id, av.date desc
    )
    select a.id, a.name, a.type, a.currency, a.decimals,
           a.opening_balance::text as opening_balance,
           a.include_in_net_worth, a.archived, a.agent_visible,
           coalesce(ts.cleared, 0)::text as cleared,
           coalesce(ts.available, 0)::text as available,
           hd.value::text as holdings_value,
           coalesce(hd.unvalued, 0)::int as unvalued_holdings,
           asv.value::text as asset_value,
           rb.rate::text as base_rate
    from acct a
    left join tx_sums ts on ts.account_id = a.id
    left join holdings hd on hd.account_id = a.id
    left join assets asv on asv.account_id = a.id
    left join lateral (
      select case when a.currency = ${hh.base} then 1::numeric
                  else (
                    select f.rate from fx_rate f
                    where f.from_currency = a.currency and f.to_currency = ${hh.base}
                    order by f.date desc limit 1
                  )
             end as rate
    ) rb on true
    order by a.sort_order, a.name
  `)) as unknown as BalanceSqlRow[];

  const accounts: AccountBalance[] = result.map((row) => {
    let cleared: bigint;
    let available: bigint;
    if (VALUED_BY_HOLDINGS.includes(row.type)) {
      cleared = toMinor(row.holdings_value ?? "0", row.decimals);
      available = cleared;
    } else if (row.type === "asset") {
      cleared = row.asset_value === null ? 0n : BigInt(row.asset_value);
      available = cleared;
    } else {
      const opening = BigInt(row.opening_balance);
      cleared = opening + BigInt(row.cleared);
      available = opening + BigInt(row.available);
    }
    const rate = row.base_rate;
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      currency: row.currency,
      includeInNetWorth: row.include_in_net_worth,
      archived: row.archived,
      agentVisible: row.agent_visible,
      isLiability: LIABILITY_ACCOUNT_TYPES.includes(row.type as (typeof LIABILITY_ACCOUNT_TYPES)[number]),
      clearedMinor: cleared.toString(),
      availableMinor: available.toString(),
      baseClearedMinor: rate === null ? null : convert(cleared, row.decimals, hh.decimals, rate).toString(),
      baseAvailableMinor: rate === null ? null : convert(available, row.decimals, hh.decimals, rate).toString(),
      unvaluedHoldings: row.unvalued_holdings,
    };
  });
  return { baseCurrency: hh.base, accounts };
}

export const getAccountBalances = defineService({
  name: "account.balances",
  action: "account.read",
  input: z.object({ includeArchived: z.boolean().optional() }),
  write: false,
  async handler(ctx, input, tx) {
    return computeBalances(ctx, tx, input.includeArchived ?? false);
  },
});

/**
 * Sum of include_in_net_worth, non-archived accounts in base currency (available balance).
 * Liabilities (credit_card, loan, mortgage) are negative and reported separately.
 */
export const netWorth = defineService({
  name: "account.netWorth",
  action: "account.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const { baseCurrency, accounts } = await computeBalances(ctx, tx, false);
    let assets = 0n;
    let liabilities = 0n;
    const missingRates = new Set<string>();
    for (const a of accounts) {
      if (!a.includeInNetWorth) continue;
      if (a.baseAvailableMinor === null) {
        missingRates.add(a.currency);
        continue;
      }
      const v = BigInt(a.baseAvailableMinor);
      if (a.isLiability) liabilities += v;
      else assets += v;
    }
    return {
      baseCurrency,
      assets: assets.toString(),
      liabilities: liabilities.toString(),
      netWorth: (assets + liabilities).toString(),
      missingRates: [...missingRates],
    };
  },
});
