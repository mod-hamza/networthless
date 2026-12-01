import { eq, and, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import type { Context } from "../context";
import { NotFoundError } from "../errors";
import { defineService } from "../service";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const ACCOUNT_IDS = z.array(z.uuid()).max(200).optional();

type Base = { code: string; decimals: number };

async function loadBase(tx: Tx, ctx: Context): Promise<Base> {
  const [hh] = await tx
    .select({ code: household.baseCurrency, decimals: currency.decimals })
    .from(household)
    .innerJoin(currency, eq(currency.code, household.baseCurrency))
    .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
  if (!hh) throw new NotFoundError("Household not found");
  return hh;
}

function rows<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

/** Half-even rounding of a numeric SQL expression to an integer. */
function halfEven(x: SQL): SQL {
  return sql`(case when abs((${x}) - trunc(${x})) = 0.5 then 2 * round((${x}) / 2) else round(${x}) end)`;
}

/** Split amount in base currency: split.amount * txn.amount_base / txn.amount (alias t = transaction, s = split). */
const BASE_AMOUNT = halfEven(
  sql`(case when t.amount = 0 then 0::numeric else s.amount::numeric * t.amount_base::numeric / t.amount::numeric end)`,
);

/**
 * Row filter shared by every report. Aliases: t = transaction, s = transaction_split, a = account.
 * Excludes drafts and soft-deleted rows. Demo rows count only when the household has no real
 * (non-demo) transactions, i.e. it is a demo household. Agent actors only see agent_visible accounts.
 */
function scope(ctx: Context, opts: { accountIds?: string[]; includeTransfers?: boolean; dateFrom?: string; dateTo?: string }): SQL {
  const hid = ctx.householdId;
  const parts: SQL[] = [
    sql`t.household_id = ${hid}`,
    sql`s.household_id = ${hid}`,
    sql`a.household_id = ${hid}`,
    sql`t.deleted_at is null`,
    sql`t.status in ('pending', 'cleared')`,
    sql`(t.is_demo = false or not exists (
      select 1 from transaction r where r.household_id = ${hid} and r.deleted_at is null and r.is_demo = false))`,
  ];
  if (!opts.includeTransfers) parts.push(sql`t.type <> 'transfer'`);
  if (ctx.actor === "agent") parts.push(sql`a.agent_visible = true`);
  if (opts.accountIds) {
    parts.push(
      opts.accountIds.length
        ? sql`t.account_id in (${sql.join(opts.accountIds.map((i) => sql`${i}::uuid`), sql`, `)})`
        : sql`false`,
    );
  }
  if (opts.dateFrom) parts.push(sql`t.date >= ${opts.dateFrom}::date`);
  if (opts.dateTo) parts.push(sql`t.date <= ${opts.dateTo}::date`);
  return sql.join(parts, sql` and `);
}

const FROM = sql`from transaction t
  join transaction_split s on s.transaction_id = t.id
  join account a on a.id = t.account_id`;

// ---------------------------------------------------------------------------

export type CategorySpend = {
  /** null = Uncategorized. */
  categoryId: string | null;
  name: string;
  color: string | null;
  /** Positive base-currency minor units, as bigint string. */
  amountMinor: string;
  hasChildren: boolean;
};

export const spendingByCategory = defineService({
  name: "report.spendingByCategory",
  action: "report.read",
  write: false,
  input: z.object({
    dateFrom: ISO_DATE,
    dateTo: ISO_DATE,
    accountIds: ACCOUNT_IDS,
    includeTransfers: z.boolean().default(false),
    /** Drill-down: show this category's direct spend plus its subcategories. */
    parentId: z.uuid().optional(),
  }),
  async handler(ctx, input, tx) {
    const base = await loadBase(tx, ctx);
    const hid = ctx.householdId;
    const where = scope(ctx, input);
    // Outflows only: expenses, plus transfer outflow legs when transfers are included.
    const kind = input.includeTransfers
      ? sql`(t.type = 'expense' or (t.type = 'transfer' and t.amount < 0))`
      : sql`t.type = 'expense'`;
    const keyId = input.parentId ? sql`c.id` : sql`coalesce(p.id, c.id)`;
    const keyName = input.parentId ? sql`c.name` : sql`coalesce(p.name, c.name)`;
    const keyColor = input.parentId ? sql`c.color` : sql`coalesce(p.color, c.color)`;
    const parentFilter = input.parentId
      ? sql`and (c.id = ${input.parentId}::uuid or c.parent_id = ${input.parentId}::uuid)`
      : sql``;

    const res = rows<{ id: string | null; name: string | null; color: string | null; total: string; has_children: boolean }>(
      await tx.execute(sql`
        select ${keyId} as id, ${keyName} as name, ${keyColor} as color,
               sum(-${BASE_AMOUNT})::text as total,
               coalesce(bool_or(exists (
                 select 1 from category k where k.parent_id = ${keyId} and k.household_id = ${hid} and k.deleted_at is null
               )), false) as has_children
        ${FROM}
        left join category c on c.id = s.category_id and c.household_id = ${hid}
        left join category p on p.id = c.parent_id and p.household_id = ${hid}
        where ${where} and ${kind} ${parentFilter}
        group by 1, 2, 3
        having sum(-${BASE_AMOUNT}) > 0
        order by sum(-${BASE_AMOUNT}) desc, 2
      `),
    );
    const items: CategorySpend[] = res.map((r) => ({
      categoryId: r.id,
      name: r.name ?? "Uncategorized",
      color: r.color,
      amountMinor: r.total,
      hasChildren: r.has_children,
    }));
    const total = items.reduce((s, i) => s + BigInt(i.amountMinor), 0n);
    return { baseCurrency: base.code, decimals: base.decimals, total: total.toString(), items };
  },
});

// ---------------------------------------------------------------------------

export type IncomeExpensePoint = { bucket: string; incomeMinor: string; expenseMinor: string; netMinor: string };

export const incomeVsExpenses = defineService({
  name: "report.incomeVsExpenses",
  action: "report.read",
  write: false,
  input: z.object({
    dateFrom: ISO_DATE,
    dateTo: ISO_DATE,
    granularity: z.enum(["month", "week"]).default("month"),
    accountIds: ACCOUNT_IDS,
    includeTransfers: z.boolean().default(false),
  }),
  async handler(ctx, input, tx) {
    const base = await loadBase(tx, ctx);
    const where = scope(ctx, input);
    const step = sql.raw(`'1 ${input.granularity}'`);
    const res = rows<{ bucket: string; income: string; expense: string }>(
      await tx.execute(sql`
        with agg as (
          select date_trunc(${sql.raw(`'${input.granularity}'`)}, t.date)::date as bucket,
                 coalesce(sum(${BASE_AMOUNT}) filter (where t.type = 'income'), 0) as income,
                 coalesce(sum(-${BASE_AMOUNT}) filter (where t.type = 'expense'), 0) as expense
          ${FROM}
          where ${where}
          group by 1
        )
        select to_char(g.bucket, 'YYYY-MM-DD') as bucket,
               coalesce(agg.income, 0)::text as income,
               coalesce(agg.expense, 0)::text as expense
        from generate_series(
          date_trunc(${sql.raw(`'${input.granularity}'`)}, ${input.dateFrom}::date)::date,
          ${input.dateTo}::date,
          ${step}::interval
        ) as g(bucket)
        left join agg on agg.bucket = g.bucket::date
        order by g.bucket
      `),
    );
    const points: IncomeExpensePoint[] = res.map((r) => ({
      bucket: r.bucket,
      incomeMinor: r.income,
      expenseMinor: r.expense,
      netMinor: (BigInt(r.income) - BigInt(r.expense)).toString(),
    }));
    return { baseCurrency: base.code, decimals: base.decimals, granularity: input.granularity, points };
  },
});

// ---------------------------------------------------------------------------

export type PayeeSpend = { payeeId: string | null; name: string; totalMinor: string; count: number };

export const topPayees = defineService({
  name: "report.topPayees",
  action: "report.read",
  write: false,
  input: z.object({
    dateFrom: ISO_DATE,
    dateTo: ISO_DATE,
    accountIds: ACCOUNT_IDS,
    includeTransfers: z.boolean().default(false),
    by: z.enum(["amount", "count"]).default("amount"),
    limit: z.number().int().min(1).max(100).default(10),
  }),
  async handler(ctx, input, tx) {
    const base = await loadBase(tx, ctx);
    const where = scope(ctx, input);
    const order = input.by === "count" ? sql`count(distinct t.id) desc, sum(-${BASE_AMOUNT}) desc` : sql`sum(-${BASE_AMOUNT}) desc`;
    const res = rows<{ payee_id: string | null; name: string; total: string; n: number }>(
      await tx.execute(sql`
        select py.id as payee_id,
               coalesce(py.name, nullif(t.raw_payee, ''), 'Unknown') as name,
               sum(-${BASE_AMOUNT})::text as total,
               count(distinct t.id)::int as n
        ${FROM}
        left join payee py on py.id = t.payee_id and py.household_id = ${ctx.householdId}
        where ${where} and t.type = 'expense'
        group by py.id, coalesce(py.name, nullif(t.raw_payee, ''), 'Unknown')
        having sum(-${BASE_AMOUNT}) > 0
        order by ${order}
        limit ${input.limit}
      `),
    );
    const items: PayeeSpend[] = res.map((r) => ({ payeeId: r.payee_id, name: r.name, totalMinor: r.total, count: r.n }));
    return { baseCurrency: base.code, decimals: base.decimals, items };
  },
});

// ---------------------------------------------------------------------------

export type DailySpend = { date: string; amountMinor: string };

export const dailySpending = defineService({
  name: "report.dailySpending",
  action: "report.read",
  write: false,
  input: z.object({
    dateFrom: ISO_DATE,
    dateTo: ISO_DATE,
    accountIds: ACCOUNT_IDS,
    includeTransfers: z.boolean().default(false),
  }),
  async handler(ctx, input, tx) {
    const base = await loadBase(tx, ctx);
    const where = scope(ctx, input);
    const res = rows<{ date: string; total: string }>(
      await tx.execute(sql`
        select to_char(t.date, 'YYYY-MM-DD') as date, sum(-${BASE_AMOUNT})::text as total
        ${FROM}
        where ${where} and t.type = 'expense'
        group by t.date
        having sum(-${BASE_AMOUNT}) > 0
        order by t.date
      `),
    );
    const days: DailySpend[] = res.map((r) => ({ date: r.date, amountMinor: r.total }));
    return { baseCurrency: base.code, decimals: base.decimals, days };
  },
});

// ---------------------------------------------------------------------------

export type RecentTransaction = {
  id: string;
  date: string;
  /** Signed minor units in the account currency. */
  amountMinor: string;
  currency: string;
  decimals: number;
  type: string;
  payee: string;
  categoryName: string | null;
  accountName: string;
};

export const recentTransactions = defineService({
  name: "report.recentTransactions",
  action: "report.read",
  write: false,
  input: z.object({ limit: z.number().int().min(1).max(50).default(8) }),
  async handler(ctx, input, tx) {
    const hid = ctx.householdId;
    const res = rows<{
      id: string;
      date: string;
      amount: string;
      currency: string;
      decimals: number;
      type: string;
      payee: string;
      category_name: string | null;
      account_name: string;
    }>(
      await tx.execute(sql`
        select t.id, to_char(t.date, 'YYYY-MM-DD') as date, t.amount::text as amount, t.currency, cur.decimals,
               t.type, coalesce(py.name, nullif(t.raw_payee, ''), 'Unknown') as payee,
               cat.name as category_name, a.name as account_name
        from transaction t
        join account a on a.id = t.account_id and a.household_id = ${hid}
        join currency cur on cur.code = t.currency
        left join payee py on py.id = t.payee_id and py.household_id = ${hid}
        left join lateral (
          select c.name from transaction_split s
          join category c on c.id = s.category_id and c.household_id = ${hid}
          where s.transaction_id = t.id and s.household_id = ${hid}
          order by abs(s.amount) desc, s.id limit 1
        ) cat on true
        where t.household_id = ${hid} and t.deleted_at is null and t.status in ('pending', 'cleared')
          and (t.is_demo = false or not exists (
            select 1 from transaction r where r.household_id = ${hid} and r.deleted_at is null and r.is_demo = false))
          ${ctx.actor === "agent" ? sql`and a.agent_visible = true` : sql``}
        order by t.date desc, t.created_at desc, t.id desc
        limit ${input.limit}
      `),
    );
    const items: RecentTransaction[] = res.map((r) => ({
      id: r.id,
      date: r.date,
      amountMinor: r.amount,
      currency: r.currency,
      decimals: r.decimals,
      type: r.type,
      payee: r.payee,
      categoryName: r.category_name,
      accountName: r.account_name,
    }));
    return items;
  },
});
