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

// ---------------------------------------------------------------------------
// Category trends

export type TrendSeries = { categoryId: string | null; name: string; color: string | null; values: string[] };

export const categoryTrends = defineService({
  name: "report.categoryTrends",
  action: "report.read",
  write: false,
  input: z.object({
    /** Top-level categories (subcategory spend rolls up). Omitted = the top `topN` by spend. */
    categoryIds: z.array(z.uuid()).max(50).optional(),
    from: ISO_DATE,
    to: ISO_DATE,
    granularity: z.enum(["day", "week", "month"]).default("month"),
    topN: z.number().int().min(1).max(12).default(5),
    accountIds: ACCOUNT_IDS,
    includeTransfers: z.boolean().default(false),
  }),
  async handler(ctx, input, tx) {
    const base = await loadBase(tx, ctx);
    const hid = ctx.householdId;
    const where = scope(ctx, { accountIds: input.accountIds, includeTransfers: input.includeTransfers, dateFrom: input.from, dateTo: input.to });
    const gran = input.granularity; // enum-validated
    const res = rows<{ bucket: string; id: string | null; name: string | null; color: string | null; total: string }>(
      await tx.execute(sql`
        select to_char(date_trunc(${sql.raw(`'${gran}'`)}, t.date), 'YYYY-MM-DD') as bucket,
               coalesce(p.id, c.id) as id, coalesce(p.name, c.name) as name, coalesce(p.color, c.color) as color,
               sum(-${BASE_AMOUNT})::text as total
        ${FROM}
        left join category c on c.id = s.category_id and c.household_id = ${hid}
        left join category p on p.id = c.parent_id and p.household_id = ${hid}
        where ${where} and t.type = 'expense'
        group by 1, 2, 3, 4
      `),
    );
    const buckets = bucketsBetween(input.from, input.to, gran);
    const byCat = new Map<string, { id: string | null; name: string; color: string | null; sum: bigint; vals: Map<string, bigint> }>();
    for (const r of res) {
      const key = r.id ?? "none";
      const e = byCat.get(key) ?? { id: r.id, name: r.name ?? "Uncategorized", color: r.color, sum: 0n, vals: new Map() };
      const v = BigInt(r.total);
      e.sum += v;
      e.vals.set(r.bucket, (e.vals.get(r.bucket) ?? 0n) + v);
      byCat.set(key, e);
    }
    let chosen = [...byCat.values()];
    if (input.categoryIds?.length) {
      const want = new Set(input.categoryIds);
      chosen = chosen.filter((e) => e.id !== null && want.has(e.id));
    } else {
      chosen = chosen.sort((a, b) => (a.sum === b.sum ? a.name.localeCompare(b.name) : a.sum > b.sum ? -1 : 1)).slice(0, input.topN);
    }
    const series: TrendSeries[] = chosen.map((e) => ({
      categoryId: e.id,
      name: e.name,
      color: e.color,
      values: buckets.map((b) => (e.vals.get(b) ?? 0n).toString()),
    }));
    return { baseCurrency: base.code, decimals: base.decimals, granularity: gran, buckets, series };
  },
});

// ---------------------------------------------------------------------------
// Report builder

export const REPORT_DIMENSIONS = ["category", "subcategory", "payee", "tag", "account", "project", "day", "week", "month"] as const;
export type ReportDimension = (typeof REPORT_DIMENSIONS)[number];
export const REPORT_MEASURES = ["sum", "count", "avg", "median"] as const;
export type ReportMeasure = (typeof REPORT_MEASURES)[number];
export const REPORT_COMPARISONS = ["none", "previous_period", "year_over_year"] as const;
export type ReportComparison = (typeof REPORT_COMPARISONS)[number];
const TIME_DIMS = ["day", "week", "month"] as const;
type TimeDim = (typeof TIME_DIMS)[number];
const isTime = (d: ReportDimension): d is TimeDim => (TIME_DIMS as readonly string[]).includes(d);

export const reportFiltersSchema = z.object({
  accountIds: ACCOUNT_IDS,
  categoryIds: z.array(z.uuid()).max(200).optional(),
  payeeIds: z.array(z.uuid()).max(200).optional(),
  tagIds: z.array(z.uuid()).max(200).optional(),
  projectId: z.uuid().optional(),
  /** Magnitude filter on |amount in base currency|, minor units. */
  amountMin: z.string().regex(/^\d{1,18}$/).optional(),
  amountMax: z.string().regex(/^\d{1,18}$/).optional(),
});
export type ReportFilters = z.output<typeof reportFiltersSchema>;

/** Shape shared by runReport and saved report definitions (which swap the dates for a relative range). */
export const reportShape = {
  dimensions: z.array(z.enum(REPORT_DIMENSIONS)).max(2).default([]),
  measures: z.array(z.enum(REPORT_MEASURES)).min(1).max(4).default(["sum"]),
  /** expense: outflows as positive spend. income: inflows. */
  flow: z.enum(["expense", "income"]).default("expense"),
  filters: reportFiltersSchema.default({}),
  comparison: z.enum(REPORT_COMPARISONS).default("none"),
  limit: z.number().int().min(1).max(1000).default(200),
};

/** Cross-field rules for dimensions and measures. Returns a message or null. */
export function checkReportShape(v: { dimensions: ReportDimension[]; measures: ReportMeasure[] }): string | null {
  if (new Set(v.dimensions).size !== v.dimensions.length) return "Dimensions must be distinct";
  if (v.dimensions.filter(isTime).length > 1) return "Use only one time bucket";
  if (new Set(v.measures).size !== v.measures.length) return "Measures must be distinct";
  return null;
}

export const reportQuerySchema = z
  .object({ ...reportShape, dateFrom: ISO_DATE, dateTo: ISO_DATE })
  .superRefine((v, c) => {
    const msg = checkReportShape(v);
    if (msg) c.addIssue({ code: "custom", message: msg });
    if (v.dateFrom > v.dateTo) c.addIssue({ code: "custom", message: "Start date is after end date" });
  });
export type ReportQuery = z.input<typeof reportQuerySchema>;

type JoinId = "cat" | "payee" | "tag" | "project";

/** Whitelist: every SQL fragment here is a constant. User strings only ever reach SQL as bound parameters. */
const DIM_SQL: Record<ReportDimension, { key: SQL; label: SQL; join?: JoinId }> = {
  category: { key: sql`coalesce(p.id, c.id)::text`, label: sql`coalesce(p.name, c.name, 'Uncategorized')`, join: "cat" },
  subcategory: { key: sql`c.id::text`, label: sql`coalesce(c.name, 'Uncategorized')`, join: "cat" },
  payee: {
    key: sql`coalesce(py.id::text, lower(coalesce(nullif(t.raw_payee, ''), 'Unknown')))`,
    label: sql`coalesce(py.name, nullif(t.raw_payee, ''), 'Unknown')`,
    join: "payee",
  },
  tag: { key: sql`tg.id::text`, label: sql`coalesce(tg.name, 'Untagged')`, join: "tag" },
  account: { key: sql`a.id::text`, label: sql`a.name` },
  project: { key: sql`pj.id::text`, label: sql`coalesce(pj.name, 'No project')`, join: "project" },
  day: { key: sql`to_char(t.date, 'YYYY-MM-DD')`, label: sql`to_char(t.date, 'YYYY-MM-DD')` },
  week: { key: sql`to_char(date_trunc('week', t.date), 'YYYY-MM-DD')`, label: sql`to_char(date_trunc('week', t.date), 'YYYY-MM-DD')` },
  month: { key: sql`to_char(date_trunc('month', t.date), 'YYYY-MM-DD')`, label: sql`to_char(date_trunc('month', t.date), 'YYYY-MM-DD')` },
};

function joinSql(id: JoinId, hid: string): SQL {
  switch (id) {
    case "cat":
      return sql`left join category c on c.id = s.category_id and c.household_id = ${hid}
        left join category p on p.id = c.parent_id and p.household_id = ${hid}`;
    case "payee":
      return sql`left join payee py on py.id = t.payee_id and py.household_id = ${hid}`;
    case "tag":
      return sql`left join transaction_tag tt on tt.transaction_id = t.id and tt.household_id = ${hid}
        left join tag tg on tg.id = tt.tag_id and tg.household_id = ${hid} and tg.deleted_at is null`;
    case "project":
      return sql`left join project pj on pj.id = coalesce(s.project_id, t.project_id) and pj.household_id = ${hid}`;
  }
}

const idList = (ids: string[]): SQL => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);

// -- calendar helpers (UTC, plain YYYY-MM-DD strings) --
const DAY_MS = 86_400_000;
const utcMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDaysIso = (d: string, n: number) => isoOf(utcMs(d) + n * DAY_MS);
function addYearsIso(d: string, n: number): string {
  const dt = new Date(utcMs(d));
  dt.setUTCFullYear(dt.getUTCFullYear() + n);
  return dt.toISOString().slice(0, 10);
}
function truncIso(d: string, g: TimeDim): string {
  if (g === "day") return d;
  const dt = new Date(utcMs(d));
  if (g === "month") return isoOf(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1));
  const dow = (dt.getUTCDay() + 6) % 7; // Monday = 0, matches date_trunc('week')
  return isoOf(dt.getTime() - dow * DAY_MS);
}
function nextBucket(b: string, g: TimeDim): string {
  if (g === "day") return addDaysIso(b, 1);
  if (g === "week") return addDaysIso(b, 7);
  const dt = new Date(utcMs(b));
  return isoOf(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1));
}
/** Every bucket start from the bucket containing `from` through `to` (capped). */
export function bucketsBetween(from: string, to: string, g: TimeDim): string[] {
  const out: string[] = [];
  for (let b = truncIso(from, g); b <= to && out.length < 2000; b = nextBucket(b, g)) out.push(b);
  return out;
}
function ordinalOf(key: string, from: string, g: TimeDim): number {
  const a = truncIso(from, g);
  if (g === "month") {
    const x = new Date(utcMs(a));
    const y = new Date(utcMs(key));
    return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + y.getUTCMonth() - x.getUTCMonth();
  }
  const days = Math.round((utcMs(key) - utcMs(a)) / DAY_MS);
  return g === "week" ? Math.round(days / 7) : days;
}
function bucketAt(from: string, g: TimeDim, i: number): string {
  let b = truncIso(from, g);
  for (let n = 0; n < i; n++) b = nextBucket(b, g);
  return b;
}

type RawRow = { keys: { id: string; label: string }[]; values: Record<string, string> };

export type ReportRow = {
  keys: { id: string; label: string }[];
  values: Record<string, string>;
  /** Present when a comparison is requested. */
  previous?: Record<string, string>;
};

async function aggregate(
  tx: Tx,
  ctx: Context,
  q: z.output<typeof reportQuerySchema>,
  dims: ReportDimension[],
  from: string,
  to: string,
  limit: number,
): Promise<RawRow[]> {
  const hid = ctx.householdId;
  const f = q.filters;
  const joins = new Set<JoinId>();
  for (const d of dims) {
    const j = DIM_SQL[d].join;
    if (j) joins.add(j);
  }
  const extra: SQL[] = [];
  if (f.categoryIds?.length) {
    joins.add("cat");
    extra.push(sql`(c.id in (${idList(f.categoryIds)}) or c.parent_id in (${idList(f.categoryIds)}))`);
  }
  if (f.payeeIds?.length) extra.push(sql`t.payee_id in (${idList(f.payeeIds)})`);
  if (f.tagIds?.length) {
    extra.push(sql`exists (select 1 from transaction_tag x where x.transaction_id = t.id and x.household_id = ${hid} and x.tag_id in (${idList(f.tagIds)}))`);
  }
  if (f.projectId) extra.push(sql`coalesce(s.project_id, t.project_id) = ${f.projectId}::uuid`);
  if (f.amountMin) extra.push(sql`abs(t.amount_base) >= ${f.amountMin}::bigint`);
  if (f.amountMax) extra.push(sql`abs(t.amount_base) <= ${f.amountMax}::bigint`);
  extra.push(q.flow === "income" ? sql`t.type = 'income'` : sql`t.type = 'expense'`);

  const where = sql.join([scope(ctx, { accountIds: f.accountIds, dateFrom: from, dateTo: to }), ...extra], sql` and `);
  const V = q.flow === "income" ? BASE_AMOUNT : sql`(-${BASE_AMOUNT})`;
  const MEASURE_SQL: Record<ReportMeasure, SQL> = {
    sum: sql`coalesce(sum(${V}), 0)::bigint::text`,
    count: sql`count(distinct t.id)::text`,
    avg: sql`coalesce(${halfEven(sql`avg(${V})`)}, 0)::bigint::text`,
    median: sql`coalesce(round(percentile_cont(0.5) within group (order by (${V})::float8)), 0)::bigint::text`,
  };

  const dimCols = dims.flatMap((d, i) => [
    sql`coalesce(${DIM_SQL[d].key}, '') as ${sql.raw(`k${i}`)}`,
    sql`${DIM_SQL[d].label} as ${sql.raw(`l${i}`)}`,
  ]);
  const measureCols = q.measures.map((m, i) => sql`${MEASURE_SQL[m]} as ${sql.raw(`m${i}`)}`);
  const groupBy = dims.length ? sql`group by ${sql.raw(dims.flatMap((_, i) => [i * 2 + 1, i * 2 + 2]).join(", "))}` : sql``;
  const timeIdx = dims.findIndex(isTime);
  const order =
    timeIdx >= 0
      ? sql`order by ${sql.raw(String(timeIdx * 2 + 1))}`
      : dims.length
        ? sql`order by (${MEASURE_SQL[q.measures[0]!]})::numeric desc`
        : sql``;
  const lim = dims.length ? sql`limit ${limit}` : sql``;

  const res = rows<Record<string, string>>(
    await tx.execute(sql`
      select ${sql.join([...dimCols, ...measureCols], sql`, `)}
      ${FROM}
      ${sql.join([...joins].map((j) => joinSql(j, hid)), sql` `)}
      where ${where}
      ${groupBy} ${order} ${lim}
    `),
  );
  return res.map((r) => ({
    keys: dims.map((_, i) => ({ id: r[`k${i}`] ?? "", label: r[`l${i}`] ?? "" })),
    values: Object.fromEntries(q.measures.map((m, i) => [m, r[`m${i}`] ?? "0"])),
  }));
}

export const runReport = defineService({
  name: "report.run",
  action: "report.read",
  write: false,
  input: reportQuerySchema,
  async handler(ctx, q, tx) {
    const base = await loadBase(tx, ctx);
    const { dateFrom: from, dateTo: to } = q;
    const dims = q.dimensions;
    const timeDim = dims.find(isTime);
    const zero = (): Record<string, string> => Object.fromEntries(q.measures.map((m) => [m, "0"]));

    let prevRange: { from: string; to: string } | null = null;
    if (q.comparison === "previous_period") {
      const len = Math.round((utcMs(to) - utcMs(from)) / DAY_MS) + 1;
      const pTo = addDaysIso(from, -1);
      prevRange = { from: addDaysIso(pTo, -(len - 1)), to: pTo };
    } else if (q.comparison === "year_over_year") {
      prevRange = { from: addYearsIso(from, -1), to: addYearsIso(to, -1) };
    }

    const cur = await aggregate(tx, ctx, q, dims, from, to, q.limit);
    const prev = prevRange ? await aggregate(tx, ctx, q, dims, prevRange.from, prevRange.to, 1000) : null;
    const totals = (await aggregate(tx, ctx, q, [], from, to, 1))[0]?.values ?? zero();
    const previousTotals = prevRange ? ((await aggregate(tx, ctx, q, [], prevRange.from, prevRange.to, 1))[0]?.values ?? zero()) : undefined;

    // Rows match by dimension key; a time bucket matches by its ordinal within each range.
    const keyOf = (keys: RawRow["keys"], rangeFrom: string) =>
      keys.map((k, i) => (isTime(dims[i]!) ? `o${ordinalOf(k.id, rangeFrom, dims[i] as TimeDim)}` : k.id)).join("|");

    const merged = new Map<string, ReportRow>();
    for (const r of cur) merged.set(keyOf(r.keys, from), { keys: r.keys, values: r.values });
    if (prev && prevRange) {
      for (const r of prev) {
        const k = keyOf(r.keys, prevRange.from);
        const hit = merged.get(k);
        if (hit) hit.previous = r.values;
        else {
          // Previous-only row: relabel time buckets with the bucket at that ordinal in the current range.
          const keys = r.keys.map((x, i) => {
            const d = dims[i]!;
            if (!isTime(d)) return x;
            const b = bucketAt(from, d, ordinalOf(x.id, prevRange.from, d));
            return { id: b, label: b };
          });
          merged.set(k, { keys, values: zero(), previous: r.values });
        }
      }
      for (const r of merged.values()) r.previous ??= zero();
    }

    // A lone time dimension gets every bucket, empty ones as zero.
    if (dims.length === 1 && timeDim) {
      for (const b of bucketsBetween(from, to, timeDim)) {
        const k = `o${ordinalOf(b, from, timeDim)}`;
        if (!merged.has(k)) merged.set(k, { keys: [{ id: b, label: b }], values: zero(), previous: prevRange ? zero() : undefined });
      }
    }

    const timeIdx = dims.findIndex(isTime);
    const out = [...merged.values()];
    if (timeIdx >= 0) out.sort((a, b) => (a.keys[timeIdx]!.id < b.keys[timeIdx]!.id ? -1 : 1));
    else if (dims.length) {
      const m = q.measures[0]!;
      out.sort((a, b) => {
        const x = BigInt(a.values[m]!);
        const y = BigInt(b.values[m]!);
        return x === y ? 0 : x > y ? -1 : 1;
      });
    }

    return {
      baseCurrency: base.code,
      decimals: base.decimals,
      dimensions: dims,
      measures: q.measures,
      flow: q.flow,
      dateFrom: from,
      dateTo: to,
      filters: q.filters,
      comparison: q.comparison,
      previousRange: prevRange,
      rows: dims.length === 1 && timeDim ? out : out.slice(0, q.limit),
      totals,
      previousTotals,
    };
  },
});
export type ReportResult = Awaited<ReturnType<typeof runReport>>;
