import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { accountBalanceSnapshot } from "@/db/schema/planning";
import { LIABILITY_ACCOUNT_TYPES } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { diffDays } from "@/lib/engine/cal";
import { todayInTz } from "@/lib/dates";
import { convert, toMinor } from "@/lib/money";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const MAX_SPAN_DAYS = 3660;
const LIABILITIES = new Set<string>(LIABILITY_ACCOUNT_TYPES);

export type HouseholdInfo = { timezone: string; base: string; baseDecimals: number };

/** Timezone, base currency and its decimals. */
export async function householdInfo(tx: Tx, householdId: string): Promise<HouseholdInfo> {
  const [hh] = await tx
    .select({ timezone: household.timezone, base: household.baseCurrency, decimals: currency.decimals })
    .from(household)
    .innerJoin(currency, eq(currency.code, household.baseCurrency))
    .where(and(eq(household.id, householdId), isNull(household.deletedAt)));
  if (!hh) throw new NotFoundError("Household not found");
  return { timezone: hh.timezone, base: hh.base, baseDecimals: hh.decimals };
}

type SnapRow = {
  account_id: string;
  day: string;
  type: string;
  currency: string;
  decimals: number;
  opening_balance: string;
  obd: string | null;
  include_in_net_worth: boolean;
  tx_sum: string;
  hold_value: string | null;
  asset_val: string | null;
  rate: string | null;
};

/**
 * Derived cache (like budget_period_snapshot), so it writes no change_record.
 * Per account and day: bank-like = opening + pending/cleared transactions up to the day; investment/crypto =
 * sum(quantity x latest price up to the day); asset = latest dated value. Base uses the latest FX rate on or
 * before that day. Accounts with no FX rate for the day are skipped.
 */
export async function buildSnapshots(tx: Tx, householdId: string, from: string, to: string): Promise<number> {
  if (to < from) throw new ValidationError("End date is before start date");
  if (diffDays(to, from) > MAX_SPAN_DAYS) throw new ValidationError("Range too long");
  const info = await householdInfo(tx, householdId);
  const rows = (await tx.execute(sql`
    with days as (
      select d::date as day from generate_series(${from}::date, ${to}::date, interval '1 day') d
    )
    select a.id as account_id, d.day::text as day, a.type, a.currency, cur.decimals,
           a.opening_balance::text as opening_balance, a.opening_balance_date::text as obd,
           a.include_in_net_worth,
           (select coalesce(sum(t.amount), 0) from transaction t
             where t.account_id = a.id and t.household_id = ${householdId} and t.deleted_at is null
               and t.status in ('pending', 'cleared') and t.date <= d.day)::text as tx_sum,
           (select sum(h.quantity * lp.price * case when h.currency = a.currency then 1 else coalesce(hfx.rate, 0) end)
              from holding h
              join lateral (select p.price from price_point p where p.holding_id = h.id and p.date <= d.day
                            order by p.date desc limit 1) lp on true
              left join lateral (select f.rate from fx_rate f where f.from_currency = h.currency
                                 and f.to_currency = a.currency and f.date <= d.day order by f.date desc limit 1) hfx on true
             where h.household_id = ${householdId} and h.account_id = a.id and h.deleted_at is null)::text as hold_value,
           (select av.value from asset_value av
             where av.account_id = a.id and av.date <= d.day and av.currency = a.currency
             order by av.date desc limit 1)::text as asset_val,
           case when a.currency = ${info.base} then '1'
                else (select f.rate::text from fx_rate f where f.from_currency = a.currency and f.to_currency = ${info.base}
                      and f.date <= d.day order by f.date desc limit 1)
           end as rate
    from account a
    join currency cur on cur.code = a.currency
    cross join days d
    where a.household_id = ${householdId} and a.deleted_at is null and a.archived = false
    order by d.day, a.id
  `)) as unknown as SnapRow[];

  const values: (typeof accountBalanceSnapshot.$inferInsert)[] = [];
  for (const r of rows) {
    if (r.rate === null) continue;
    let balance: bigint;
    if (r.type === "investment" || r.type === "crypto") balance = toMinor(r.hold_value ?? "0", r.decimals);
    else if (r.type === "asset") balance = r.asset_val === null ? 0n : BigInt(r.asset_val);
    else balance = (r.obd === null || r.obd <= r.day ? BigInt(r.opening_balance) : 0n) + BigInt(r.tx_sum);
    values.push({
      householdId,
      accountId: r.account_id,
      date: r.day,
      balance,
      currency: r.currency,
      balanceBase: convert(balance, r.decimals, info.baseDecimals, r.rate),
      fxRate: r.rate,
      includeInNetWorth: r.include_in_net_worth,
    });
  }
  for (let i = 0; i < values.length; i += 500) {
    await tx
      .insert(accountBalanceSnapshot)
      .values(values.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [accountBalanceSnapshot.accountId, accountBalanceSnapshot.date],
        set: {
          balance: sql`excluded.balance`,
          currency: sql`excluded.currency`,
          balanceBase: sql`excluded.balance_base`,
          fxRate: sql`excluded.fx_rate`,
          includeInNetWorth: sql`excluded.include_in_net_worth`,
        },
      });
  }
  return values.length;
}

export const snapshotNetWorth = defineService({
  name: "networth.snapshot",
  action: "networth.snapshot",
  write: true,
  input: z.object({ date: ISO_DATE.optional() }),
  async handler(ctx, input, tx) {
    const info = await householdInfo(tx, ctx.householdId);
    const date = input.date ?? todayInTz(info.timezone);
    const written = await buildSnapshots(tx, ctx.householdId, date, date);
    return { date, written };
  },
});

export const rebuildSnapshots = defineService({
  name: "networth.rebuild",
  action: "networth.snapshot",
  write: true,
  input: z.object({ fromDate: ISO_DATE, toDate: ISO_DATE.optional() }),
  async handler(ctx, input, tx) {
    const info = await householdInfo(tx, ctx.householdId);
    const to = input.toDate ?? todayInTz(info.timezone);
    const written = await buildSnapshots(tx, ctx.householdId, input.fromDate, to);
    return { from: input.fromDate, to, written };
  },
});

/** For the nightly job: snapshot today (household timezone) for every live household. One failure never stops the rest. */
export async function snapshotAllHouseholds(opts: { now?: Date } = {}) {
  const hhs = await db.select({ id: household.id, tz: household.timezone }).from(household).where(isNull(household.deletedAt));
  const results: { householdId: string; ok: boolean; written?: number; error?: string }[] = [];
  for (const h of hhs) {
    try {
      const date = todayInTz(h.tz, opts.now);
      const written = await db.transaction((tx) => buildSnapshots(tx, h.id, date, date));
      results.push({ householdId: h.id, ok: true, written });
    } catch (e) {
      results.push({ householdId: h.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

export type HistoryPoint = {
  date: string;
  /** Base-currency minor units as strings. Liabilities are negative. */
  assets: string;
  liabilities: string;
  net: string;
  byType: Record<string, string>;
};

export const history = defineService({
  name: "networth.history",
  action: "networth.read",
  write: false,
  input: z.object({ from: ISO_DATE, to: ISO_DATE }),
  async handler(ctx, input, tx) {
    const info = await householdInfo(tx, ctx.householdId);
    const rows = (await tx.execute(sql`
      select s.date::text as date, a.type, sum(s.balance_base)::text as total
      from account_balance_snapshot s
      join account a on a.id = s.account_id and a.deleted_at is null
      where s.household_id = ${ctx.householdId} and s.include_in_net_worth = true
        and s.date >= ${input.from}::date and s.date <= ${input.to}::date
      group by s.date, a.type
      order by s.date
    `)) as unknown as { date: string; type: string; total: string }[];
    const byDate = new Map<string, HistoryPoint & { a: bigint; l: bigint }>();
    for (const r of rows) {
      let p = byDate.get(r.date);
      if (!p) {
        p = { date: r.date, assets: "0", liabilities: "0", net: "0", byType: {}, a: 0n, l: 0n };
        byDate.set(r.date, p);
      }
      const v = BigInt(r.total);
      p.byType[r.type] = v.toString();
      if (LIABILITIES.has(r.type)) p.l += v;
      else p.a += v;
    }
    const points: HistoryPoint[] = [...byDate.values()].map(({ a, l, ...p }) => ({
      ...p,
      assets: a.toString(),
      liabilities: l.toString(),
      net: (a + l).toString(),
    }));
    return { baseCurrency: info.base, baseDecimals: info.baseDecimals, points };
  },
});
