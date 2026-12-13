import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { anomalyAlert, category, payee } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { userPreference } from "@/db/schema/reporting";
import { todayInTz } from "@/lib/dates";
import { addDays, addMonths, daysInMonth, fmtDate, parseDate } from "@/lib/engine/cal";
import { isAnomaly, median, robustZ } from "@/lib/engine/anomaly";
import { format } from "@/lib/money";
import type { Context } from "../context";
import { NotFoundError } from "../errors";
import { defineService, type Helpers } from "../service";
import { emit } from "./notifications";

/** PRD 6.13 anomaly alerts: robust median/MAD baselines over the trailing 6 months. */

export const SENSITIVITIES = ["low", "med", "high"] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];
/** Modified z-score thresholds. Higher = fewer alerts. */
export const Z_BY_SENSITIVITY: Record<Sensitivity, number> = { low: 5, med: 3.5, high: 2.5 };
export const DEFAULT_SENSITIVITY: Sensitivity = "med";

/** Minimum history before a baseline is trusted. */
const MIN_HISTORY = 5;
/** A flagged amount must also be at least this multiple of the median (guards tiny-MAD noise). */
const MIN_RATIO = 1.5;
const LOOKBACK_MONTHS = 6;
const SCAN_RECENT_DAYS = 3;
const SCAN_LIMIT = 500;
const PACE_MIN_DAY = 5;
const SUB_PRICE_DAYS = 35;

const PREF_KEY = "anomalySensitivity";

async function loadSensitivity(tx: Tx, householdId: string): Promise<Sensitivity> {
  const [row] = await tx
    .select({ v: sql<string | null>`${userPreference.data} ->> ${PREF_KEY}` })
    .from(userPreference)
    .where(and(eq(userPreference.householdId, householdId), sql`${userPreference.data} ->> ${PREF_KEY} is not null`))
    .orderBy(desc(userPreference.updatedAt))
    .limit(1);
  return (SENSITIVITIES as readonly string[]).includes(row?.v ?? "") ? (row!.v as Sensitivity) : DEFAULT_SENSITIVITY;
}

export const getAnomalySensitivity = defineService({
  name: "anomaly.getSensitivity",
  action: "anomaly.read",
  write: false,
  input: z.object({}),
  handler: (ctx, _i, tx) => loadSensitivity(tx, ctx.householdId),
});

/** Stored in the caller's user_preference.data. The household uses the most recently changed value. */
export const setAnomalySensitivity = defineService({
  name: "anomaly.setSensitivity",
  action: "anomaly.update",
  write: true,
  input: z.object({ sensitivity: z.enum(SENSITIVITIES) }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select()
      .from(userPreference)
      .where(and(eq(userPreference.householdId, ctx.householdId), eq(userPreference.userId, ctx.userId)));
    if (row) {
      await tx
        .update(userPreference)
        .set({ data: { ...(row.data as object), [PREF_KEY]: input.sensitivity }, updatedAt: new Date() })
        .where(and(eq(userPreference.id, row.id), eq(userPreference.householdId, ctx.householdId)));
    } else {
      await tx
        .insert(userPreference)
        .values({ householdId: ctx.householdId, userId: ctx.userId, data: { [PREF_KEY]: input.sensitivity } });
    }
    return { sensitivity: input.sensitivity };
  },
});

/* --------------------------------- helpers --------------------------------- */

type Env = {
  tx: Tx;
  ctx: Context;
  record: Helpers["record"];
  z: number;
  base: { code: string; decimals: number };
  tz: string;
  today: string;
};

async function loadEnv(tx: Tx, ctx: Context, record: Helpers["record"]): Promise<Env> {
  const [hh] = await tx
    .select({ base: household.baseCurrency, tz: household.timezone })
    .from(household)
    .where(eq(household.id, ctx.householdId));
  if (!hh) throw new NotFoundError("Household not found");
  const [cur] = await tx.select({ decimals: currency.decimals }).from(currency).where(eq(currency.code, hh.base));
  return {
    tx,
    ctx,
    record,
    z: Z_BY_SENSITIVITY[await loadSensitivity(tx, ctx.householdId)],
    base: { code: hh.base, decimals: cur?.decimals ?? 2 },
    tz: hh.tz,
    today: todayInTz(hh.tz),
  };
}

const money = (env: Env, minor: number | bigint) => format(BigInt(Math.round(Number(minor))), env.base);

/** Expected alert with same payee + category and amount within +/-20% suppresses a new one. */
async function isSuppressed(env: Env, payeeId: string | null, categoryId: string | null, amount: number): Promise<boolean> {
  const rows = (await env.tx.execute(sql`
    select 1 from anomaly_alert
    where household_id = ${env.ctx.householdId} and status = 'expected'
      and payee_id is not distinct from ${payeeId}::uuid and category_id is not distinct from ${categoryId}::uuid
      and ${amount}::numeric between amount::numeric * 0.8 and amount::numeric * 1.2
    limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

type NewAlert = {
  kind: (typeof anomalyAlert.$inferInsert)["kind"];
  transactionId?: string | null;
  categoryId?: string | null;
  payeeId?: string | null;
  periodStart?: string | null;
  amount: number;
  currency: string;
  reason: string;
  title: string;
  details: Record<string, unknown>;
  notify: boolean;
};

async function createAlert(env: Env, a: NewAlert): Promise<string> {
  const [row] = await env.tx
    .insert(anomalyAlert)
    .values({
      householdId: env.ctx.householdId,
      kind: a.kind,
      transactionId: a.transactionId ?? null,
      categoryId: a.categoryId ?? null,
      payeeId: a.payeeId ?? null,
      periodStart: a.periodStart ?? null,
      amount: BigInt(Math.round(a.amount)),
      currency: a.currency,
      details: { ...a.details, reason: a.reason, sensitivityZ: env.z },
    })
    .returning();
  await env.record("anomaly_alert", row.id, "create", null, row);
  if (a.notify) {
    await emit(env.tx, env.ctx.householdId, {
      type: "anomaly",
      title: a.title,
      body: a.reason,
      url: "/insights",
      dedupeKey: row.id,
    });
  }
  return row.id;
}

/* ------------------------------ per transaction ------------------------------ */

type TxRow = {
  id: string;
  date: string;
  amount_base: string;
  payee_id: string | null;
  payee_name: string | null;
  category_id: string | null;
};

const CATEGORY_OF = sql`(select s.category_id from transaction_split s where s.transaction_id = t.id and s.household_id = t.household_id order by abs(s.amount) desc, s.id limit 1)`;

async function history(env: Env, t: TxRow, by: { payeeId: string } | { categoryId: string | null }): Promise<number[]> {
  const from = addMonths(t.date, -LOOKBACK_MONTHS);
  const filter =
    "payeeId" in by
      ? sql`t.payee_id = ${by.payeeId}::uuid`
      : sql`${CATEGORY_OF} is not distinct from ${by.categoryId}::uuid`;
  const rows = (await env.tx.execute(sql`
    select (-t.amount_base)::text as v from transaction t
    where t.household_id = ${env.ctx.householdId} and t.deleted_at is null and t.type = 'expense'
      and t.status <> 'draft' and t.amount_base < 0 and t.id <> ${t.id}::uuid
      and t.date >= ${from} and t.date <= ${t.date} and ${filter}
    limit 2000`)) as unknown as { v: string }[];
  return rows.map((r) => Number(r.v));
}

async function alreadyAlerted(env: Env, transactionId: string, kind: NewAlert["kind"]): Promise<boolean> {
  const [r] = await env.tx
    .select({ id: anomalyAlert.id })
    .from(anomalyAlert)
    .where(
      and(
        eq(anomalyAlert.householdId, env.ctx.householdId),
        eq(anomalyAlert.transactionId, transactionId),
        eq(anomalyAlert.kind, kind),
      ),
    )
    .limit(1);
  return !!r;
}

/** Positive outlier: robustly anomalous AND clearly above the median. */
function tooLarge(x: number, hist: number[], z: number): boolean {
  return hist.length >= MIN_HISTORY && isAnomaly(x, hist, z) && x > median(hist) * MIN_RATIO && robustZ(x, hist) > 0;
}

async function checkOne(env: Env, transactionId: string): Promise<string | null> {
  const [t] = (await env.tx.execute(sql`
    select t.id, t.date::text as date, t.amount_base::text as amount_base, t.payee_id, coalesce(p.name, t.raw_payee) as payee_name, ${CATEGORY_OF} as category_id
    from transaction t left join payee p on p.id = t.payee_id and p.household_id = t.household_id
    where t.id = ${transactionId}::uuid and t.household_id = ${env.ctx.householdId} and t.deleted_at is null
      and t.type = 'expense' and t.status <> 'draft' and t.amount_base < 0`)) as unknown as TxRow[];
  if (!t) return null;
  const x = -Number(t.amount_base);
  const label = t.payee_name ?? "This transaction";

  let kind: NewAlert["kind"] | null = null;
  let reason = "";
  let baseline = 0;
  let z = 0;
  let n = 0;

  const payeeHist = t.payee_id ? await history(env, t, { payeeId: t.payee_id }) : [];
  if (payeeHist.length >= MIN_HISTORY) {
    if (tooLarge(x, payeeHist, env.z)) {
      kind = "large_transaction";
      baseline = median(payeeHist);
      z = robustZ(x, payeeHist);
      n = payeeHist.length;
      reason = `${label}: ${money(env, x)} is far above the usual ${money(env, baseline)} for this payee.`;
    }
  } else {
    const catHist = await history(env, t, { categoryId: t.category_id });
    if (tooLarge(x, catHist, env.z)) {
      baseline = median(catHist);
      z = robustZ(x, catHist);
      n = catHist.length;
      let isNew = false;
      if (t.payee_id) {
        const [r] = (await env.tx.execute(sql`
          select count(*)::int as c from transaction
          where household_id = ${env.ctx.householdId} and payee_id = ${t.payee_id}::uuid and id <> ${t.id}::uuid and deleted_at is null`)) as unknown as { c: number }[];
        isNew = (r?.c ?? 0) === 0;
      }
      kind = isNew ? "new_payee_large" : "large_transaction";
      reason = isNew
        ? `${label} is a new payee and ${money(env, x)} is far above the usual ${money(env, baseline)} for its category.`
        : `${label}: ${money(env, x)} is far above the usual ${money(env, baseline)} for its category.`;
    }
  }
  if (!kind) return null;
  if (await alreadyAlerted(env, t.id, kind)) return null;
  if (await isSuppressed(env, t.payee_id, t.category_id, x)) return null;

  return createAlert(env, {
    kind,
    transactionId: t.id,
    categoryId: t.category_id,
    payeeId: t.payee_id,
    amount: x,
    currency: env.base.code,
    reason,
    title: kind === "new_payee_large" ? "Large charge from a new payee" : "Unusually large transaction",
    details: { median: baseline, z, historyCount: n, date: t.date, payee: t.payee_name },
    notify: true,
  });
}

/** Check one transaction (call on create, inside the caller's tx). Returns the alert id or null. */
export async function checkAnomalies(tx: Tx, ctx: Context, record: Helpers["record"], transactionId: string) {
  return checkOne(await loadEnv(tx, ctx, record), transactionId);
}

/* -------------------------------- periodic -------------------------------- */

async function scanPace(env: Env): Promise<number> {
  const [y, m, d] = (() => {
    const p = parseDate(env.today);
    return [p.y, p.m, p.d] as const;
  })();
  if (d < PACE_MIN_DAY) return 0;
  const monthStart = fmtDate(y, m, 1);
  const from = addMonths(monthStart, -LOOKBACK_MONTHS);
  const rows = (await env.tx.execute(sql`
    select s.category_id::text as category_id, t.date::text as date, (-coalesce(s.amount_base, s.amount))::text as spend
    from transaction_split s join transaction t on t.id = s.transaction_id and t.household_id = s.household_id
    where s.household_id = ${env.ctx.householdId} and t.deleted_at is null and t.type = 'expense' and t.status <> 'draft'
      and s.category_id is not null and not s.exclude_from_budget and t.date >= ${from} and t.date <= ${env.today}`)) as unknown as {
    category_id: string;
    date: string;
    spend: string;
  }[];

  // Month-to-date windows: same day-of-month cut-off for each of the previous months.
  const windows = Array.from({ length: LOOKBACK_MONTHS }, (_, i) => {
    const start = addMonths(monthStart, -(i + 1));
    const p = parseDate(start);
    return { start, end: addDays(start, Math.min(d, daysInMonth(p.y, p.m)) - 1) };
  });
  const byCat = new Map<string, { cur: number; hist: number[] }>();
  for (const r of rows) {
    const e = byCat.get(r.category_id) ?? { cur: 0, hist: Array<number>(LOOKBACK_MONTHS).fill(0) };
    const v = Number(r.spend);
    if (r.date >= monthStart) e.cur += v;
    else {
      const i = windows.findIndex((w) => r.date >= w.start && r.date <= w.end);
      if (i >= 0) e.hist[i]! += v;
    }
    byCat.set(r.category_id, e);
  }

  let created = 0;
  for (const [categoryId, e] of byCat) {
    if (e.cur <= 0 || e.hist.filter((v) => v > 0).length < 3) continue;
    const med = median(e.hist);
    if (med <= 0 || e.cur < med * MIN_RATIO || !isAnomaly(e.cur, e.hist, env.z)) continue;
    const [dup] = await env.tx
      .select({ id: anomalyAlert.id })
      .from(anomalyAlert)
      .where(
        and(
          eq(anomalyAlert.householdId, env.ctx.householdId),
          eq(anomalyAlert.kind, "category_pace"),
          eq(anomalyAlert.categoryId, categoryId),
          eq(anomalyAlert.periodStart, monthStart),
        ),
      )
      .limit(1);
    if (dup || (await isSuppressed(env, null, categoryId, e.cur))) continue;
    const [cat] = await env.tx
      .select({ name: category.name })
      .from(category)
      .where(and(eq(category.id, categoryId), eq(category.householdId, env.ctx.householdId)));
    const name = cat?.name ?? "A category";
    await createAlert(env, {
      kind: "category_pace",
      categoryId,
      periodStart: monthStart,
      amount: e.cur,
      currency: env.base.code,
      reason: `${name}: ${money(env, e.cur)} spent by day ${d}, versus about ${money(env, med)} at this point in a typical month.`,
      title: `${name} spending is running high`,
      details: { median: med, z: robustZ(e.cur, e.hist), historyCount: e.hist.length, dayOfMonth: d },
      notify: true,
    });
    created++;
  }
  return created;
}

/** Consumes subscription price changes (subscription_price rows after the first) as alerts. */
async function scanPriceChanges(env: Env): Promise<number> {
  const from = addDays(env.today, -SUB_PRICE_DAYS);
  const rows = (await env.tx.execute(sql`
    select sp.id::text as id, sp.subscription_id::text as sub_id, sp.amount::text as amount, sp.currency, sp.effective_date::text as date,
           sp.transaction_id::text as transaction_id, s.name, s.payee_id::text as payee_id, s.category_id::text as category_id,
           (select prev.amount::text from subscription_price prev
             where prev.subscription_id = sp.subscription_id and prev.household_id = sp.household_id
               and (prev.effective_date, prev.created_at) < (sp.effective_date, sp.created_at)
             order by prev.effective_date desc, prev.created_at desc limit 1) as prev_amount
    from subscription_price sp join subscription s on s.id = sp.subscription_id and s.household_id = sp.household_id
    where sp.household_id = ${env.ctx.householdId} and s.deleted_at is null and sp.effective_date >= ${from}`)) as unknown as {
    id: string;
    sub_id: string;
    amount: string;
    currency: string;
    date: string;
    transaction_id: string | null;
    name: string;
    payee_id: string | null;
    category_id: string | null;
    prev_amount: string | null;
  }[];
  let created = 0;
  for (const r of rows) {
    if (r.prev_amount === null || r.prev_amount === r.amount) continue;
    const [dup] = (await env.tx.execute(sql`
      select 1 from anomaly_alert where household_id = ${env.ctx.householdId} and kind = 'subscription_price_change'
        and details ->> 'subscriptionPriceId' = ${r.id} limit 1`)) as unknown as unknown[];
    if (dup) continue;
    const to = Number(r.amount);
    if (await isSuppressed(env, r.payee_id, r.category_id, to)) continue;
    const info = { code: r.currency, decimals: env.base.decimals };
    const fmt = (v: string) => format(BigInt(v), r.currency === env.base.code ? env.base : info);
    await createAlert(env, {
      kind: "subscription_price_change",
      transactionId: r.transaction_id,
      categoryId: r.category_id,
      payeeId: r.payee_id,
      amount: to,
      currency: r.currency,
      reason: `${r.name} now costs ${fmt(r.amount)}, ${Number(r.amount) < Number(r.prev_amount) ? "down" : "up"} from ${fmt(r.prev_amount)}.`,
      title: `${r.name} changed price`,
      details: { subscriptionPriceId: r.id, subscriptionId: r.sub_id, from: Number(r.prev_amount), to, date: r.date },
      // The subscriptions job already notifies price changes.
      notify: false,
    });
    created++;
  }
  return created;
}

/** One household: recent transactions, month pace per category, subscription price changes. */
export const scanAnomalies = defineService({
  name: "anomaly.scan",
  action: "anomaly.scan",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx, { record }) {
    const env = await loadEnv(tx, ctx, record);
    const since = new Date(Date.now() - SCAN_RECENT_DAYS * 86_400_000);
    const recent = (await tx.execute(sql`
      select id from transaction
      where household_id = ${ctx.householdId} and deleted_at is null and type = 'expense' and status <> 'draft'
        and created_at >= ${since.toISOString()}::timestamptz
      order by created_at desc limit ${SCAN_LIMIT}`)) as unknown as { id: string }[];
    let large = 0;
    for (const r of recent) if (await checkOne(env, r.id)) large++;
    return { checked: recent.length, large, pace: await scanPace(env), priceChanges: await scanPriceChanges(env) };
  },
});

/** Per-transaction check as a service (for callers outside a transaction). */
export const checkTransactionAnomalies = defineService({
  name: "anomaly.checkTransaction",
  action: "anomaly.scan",
  write: true,
  input: z.object({ transactionId: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    return { alertId: await checkOne(await loadEnv(tx, ctx, record), input.transactionId) };
  },
});

/* ---------------------------------- views ---------------------------------- */

export type AnomalyView = {
  id: string;
  kind: (typeof anomalyAlert.$inferSelect)["kind"];
  status: (typeof anomalyAlert.$inferSelect)["status"];
  reason: string;
  amount: string | null;
  currency: string | null;
  decimals: number;
  transactionId: string | null;
  payeeName: string | null;
  categoryName: string | null;
  createdAt: Date;
};

export const listAnomalies = defineService({
  name: "anomaly.list",
  action: "anomaly.read",
  write: false,
  input: z
    .object({ status: z.enum(["open", "dismissed", "expected"]).default("open"), limit: z.number().int().min(1).max(200).default(100) })
    .default({ status: "open", limit: 100 }),
  async handler(ctx, input, tx): Promise<AnomalyView[]> {
    const rows = await tx
      .select({
        a: anomalyAlert,
        payeeName: payee.name,
        categoryName: category.name,
        decimals: currency.decimals,
      })
      .from(anomalyAlert)
      .leftJoin(payee, and(eq(payee.id, anomalyAlert.payeeId), eq(payee.householdId, ctx.householdId)))
      .leftJoin(category, and(eq(category.id, anomalyAlert.categoryId), eq(category.householdId, ctx.householdId)))
      .leftJoin(currency, eq(currency.code, anomalyAlert.currency))
      .where(and(eq(anomalyAlert.householdId, ctx.householdId), eq(anomalyAlert.status, input.status)))
      .orderBy(desc(anomalyAlert.createdAt))
      .limit(input.limit);
    return rows.map(({ a, payeeName, categoryName, decimals }) => ({
      id: a.id,
      kind: a.kind,
      status: a.status,
      reason: String((a.details as { reason?: string }).reason ?? "Looks unusual compared with your history."),
      amount: a.amount === null ? null : a.amount.toString(),
      currency: a.currency,
      decimals: decimals ?? 2,
      transactionId: a.transactionId,
      payeeName,
      categoryName,
      createdAt: a.createdAt,
    }));
  },
});

async function setStatus(ctx: Context, tx: Tx, record: Helpers["record"], id: string, status: "dismissed" | "expected") {
  const [before] = await tx
    .select()
    .from(anomalyAlert)
    .where(and(eq(anomalyAlert.id, id), eq(anomalyAlert.householdId, ctx.householdId)));
  if (!before) throw new NotFoundError("Alert not found");
  const [after] = await tx
    .update(anomalyAlert)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(anomalyAlert.id, id), eq(anomalyAlert.householdId, ctx.householdId)))
    .returning();
  await record("anomaly_alert", id, "update", before, after);
  return { id, status };
}

export const dismissAnomaly = defineService({
  name: "anomaly.dismiss",
  action: "anomaly.update",
  write: true,
  input: z.object({ id: z.uuid() }),
  handler: (ctx, input, tx, { record }) => setStatus(ctx, tx, record, input.id, "dismissed"),
});

/** "Expected": also suppresses future alerts for the same payee + category within +/-20% of this amount. */
export const markAnomalyExpected = defineService({
  name: "anomaly.markExpected",
  action: "anomaly.update",
  write: true,
  input: z.object({ id: z.uuid() }),
  handler: (ctx, input, tx, { record }) => setStatus(ctx, tx, record, input.id, "expected"),
});
