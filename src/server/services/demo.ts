import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { account } from "@/db/schema/accounts";
import { category } from "@/db/schema/categorization";
import { household, householdMember, session } from "@/db/schema/identity";
import { currency, fxRate } from "@/db/schema/money";
import { userPreference } from "@/db/schema/reporting";
import { transaction } from "@/db/schema/transactions";
import { todayInTz } from "@/lib/dates";
import { toMinor } from "@/lib/money";
import type { Context } from "../context";
import { buildDemoFx, buildDemoPlan, pickDemoCurrencies, usdPer, type DemoAccountKey } from "../demo-data";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { createAccount } from "./accounts";
import { createBudget, setAllocation, setBudgetCategory } from "./budgets";
import { applyStarterTemplate } from "./categories";
import { createRefund, createTransaction, createTransfer } from "./transactions";

/**
 * Demo mode (PRD 7). The sandbox is a separate household owned by the same user.
 * There is no is_demo column on household, so the marker lives in user_preference.data:
 *   demo household row:  { demo: true, realHouseholdId, seeded }
 *   real household row:  { demoHouseholdId }
 * Switching is a session update (session.household_id). Pre-auth-style helpers: these take the
 * caller's Context plus its sessionId and check ownership themselves.
 */
export type DemoCtx = Context & { sessionId: string };

type PrefData = {
  demo?: boolean;
  seeded?: boolean;
  realHouseholdId?: string;
  demoHouseholdId?: string;
  onboarding?: { step?: number; completed?: boolean };
  [k: string]: unknown;
};

async function readPref(householdId: string, userId: string): Promise<PrefData> {
  const [row] = await db
    .select({ data: userPreference.data })
    .from(userPreference)
    .where(and(eq(userPreference.householdId, householdId), eq(userPreference.userId, userId)));
  return (row?.data ?? {}) as PrefData;
}

/** Merge `patch` into user_preference.data (shallow). `null` values delete the key. */
export async function mergePref(householdId: string, userId: string, patch: Record<string, unknown>) {
  const json = JSON.stringify(patch);
  const deletes = Object.entries(patch)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  let expr = sql`${userPreference.data} || ${json}::jsonb`;
  for (const k of deletes) expr = sql`(${expr}) - ${k}::text`;
  await db
    .insert(userPreference)
    .values({ householdId, userId, data: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null)) })
    .onConflictDoUpdate({
      target: [userPreference.householdId, userPreference.userId],
      set: { data: expr, updatedAt: new Date() },
    });
}

/** True when the caller's active household is the demo sandbox. The orchestrator mounts the banner from this. */
export async function isDemoHousehold(ctx: Pick<Context, "householdId" | "userId">): Promise<boolean> {
  return (await readPref(ctx.householdId, ctx.userId)).demo === true;
}

async function liveHousehold(id: string) {
  const [h] = await db
    .select()
    .from(household)
    .where(and(eq(household.id, id), isNull(household.deletedAt)));
  return h ?? null;
}

async function isOwner(householdId: string, userId: string) {
  const [m] = await db
    .select({ role: householdMember.role })
    .from(householdMember)
    .where(and(eq(householdMember.householdId, householdId), eq(householdMember.userId, userId)));
  return m?.role === "owner";
}

async function pointSession(sessionId: string, userId: string, householdId: string) {
  await db
    .update(session)
    .set({ householdId })
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)));
}

/** The user's demo household id, when one exists and is still marked as demo. */
async function findDemoId(ctx: Pick<Context, "householdId" | "userId">): Promise<{ demoId: string; realId: string } | null> {
  const here = await readPref(ctx.householdId, ctx.userId);
  if (here.demo && here.realHouseholdId) return { demoId: ctx.householdId, realId: here.realHouseholdId };
  if (here.demoHouseholdId) {
    const dp = await readPref(here.demoHouseholdId, ctx.userId);
    if (dp.demo && (await liveHousehold(here.demoHouseholdId))) return { demoId: here.demoHouseholdId, realId: ctx.householdId };
  }
  return null;
}

export async function enterDemo(ctx: DemoCtx): Promise<{ householdId: string; created: boolean }> {
  if (await isDemoHousehold(ctx)) return { householdId: ctx.householdId, created: false };
  if (ctx.role !== "owner") throw new ForbiddenError("Only the household owner can start the demo");
  const realId = ctx.householdId;

  let found = await findDemoId(ctx);
  if (found) {
    const dp = await readPref(found.demoId, ctx.userId);
    if (dp.seeded && (await isOwner(found.demoId, ctx.userId))) {
      await pointSession(ctx.sessionId, ctx.userId, found.demoId);
      return { householdId: found.demoId, created: false };
    }
    await purgeDemo(ctx); // half-seeded leftovers
    found = null;
  }

  const real = await liveHousehold(realId);
  if (!real) throw new NotFoundError("Household not found");

  const demoId = await db.transaction(async (tx) => {
    const [h] = await tx
      .insert(household)
      .values({
        name: "Demo household",
        baseCurrency: real.baseCurrency,
        timezone: real.timezone,
        firstDayOfWeek: real.firstDayOfWeek,
      })
      .returning({ id: household.id });
    await tx.insert(householdMember).values({ householdId: h!.id, userId: ctx.userId, role: "owner" });
    return h!.id;
  });
  await mergePref(demoId, ctx.userId, { demo: true, realHouseholdId: realId, seeded: false, onboarding: { completed: true } });
  await mergePref(realId, ctx.userId, { demoHouseholdId: demoId });

  try {
    await seedDemo({ userId: ctx.userId, householdId: demoId, role: "owner", actor: "user" }, real);
    await mergePref(demoId, ctx.userId, { seeded: true });
  } catch (e) {
    await purgeDemo({ ...ctx, householdId: realId });
    throw e;
  }
  await pointSession(ctx.sessionId, ctx.userId, demoId);
  return { householdId: demoId, created: true };
}

/** Back to the real household. Safe to call when not in demo. */
export async function exitDemo(ctx: DemoCtx): Promise<{ householdId: string }> {
  const here = await readPref(ctx.householdId, ctx.userId);
  if (!here.demo) return { householdId: ctx.householdId };
  let realId = here.realHouseholdId;
  if (!realId || !(await liveHousehold(realId)) || !(await isOwner(realId, ctx.userId))) {
    const [m] = await db
      .select({ householdId: householdMember.householdId })
      .from(householdMember)
      .innerJoin(household, eq(household.id, householdMember.householdId))
      .where(and(eq(householdMember.userId, ctx.userId), isNull(household.deletedAt)))
      .orderBy(householdMember.createdAt);
    if (!m) throw new ConflictError("No real household to return to");
    realId = m.householdId;
  }
  await pointSession(ctx.sessionId, ctx.userId, realId);
  return { householdId: realId };
}

const TABLES_SQL = sql`
  select c.table_name as name
  from information_schema.columns c
  join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
  where c.table_schema = 'public' and c.column_name = 'household_id' and t.table_type = 'BASE TABLE'`;

/**
 * Hard-deletes the demo household and everything in it. Hard delete is allowed ONLY here: every DELETE is
 * scoped by household_id = the demo household, which must be marked demo for this user.
 * Real data and global tables (currency, fx_rate) are never touched.
 */
export async function purgeDemo(ctx: DemoCtx): Promise<{ purged: boolean }> {
  const found = await findDemoId(ctx);
  if (!found) return { purged: false };
  const { demoId, realId } = found;
  const dp = await readPref(demoId, ctx.userId);
  if (dp.demo !== true) throw new ForbiddenError("Not a demo household");
  if (demoId === realId) throw new ForbiddenError("Refusing to purge the real household");

  // Move every session of this user off the demo household first.
  await db
    .update(session)
    .set({ householdId: realId })
    .where(and(eq(session.householdId, demoId)));

  await db.transaction(async (tx) => {
    const rows = (await tx.execute(TABLES_SQL)) as unknown as { name: string }[];
    let pending = rows.map((r) => r.name).filter((n) => n !== "household" && /^[a-z_][a-z0-9_]*$/.test(n));
    // FK order is not known statically; retry in savepoints until nothing is left.
    for (let pass = 0; pass < 12 && pending.length > 0; pass++) {
      const next: string[] = [];
      for (const name of pending) {
        try {
          await tx.transaction(async (sp) => {
            await sp.execute(sql`delete from ${sql.identifier(name)} where household_id = ${demoId}`);
          });
        } catch {
          next.push(name);
        }
      }
      if (next.length === pending.length) break;
      pending = next;
    }
    if (pending.length > 0) throw new ConflictError(`Could not purge demo data (${pending.join(", ")})`);
    await tx.delete(household).where(eq(household.id, demoId));
  });

  const rp = await readPref(realId, ctx.userId);
  if (rp.demoHouseholdId === demoId) await mergePref(realId, ctx.userId, { demoHouseholdId: null });
  return { purged: true };
}

/* ------------------------------------------------------------------ */
/* seeding                                                             */
/* ------------------------------------------------------------------ */

async function seedDemo(dctx: Context, real: { baseCurrency: string; timezone: string }) {
  const base = real.baseCurrency;
  const [c0, c1, c2] = pickDemoCurrencies(base);
  const ccys = [c0, c1, c2];
  const curRows = await db.select().from(currency).where(inArray(currency.code, ccys));
  const decimals = new Map(curRows.map((r) => [r.code, r.decimals]));
  for (const c of ccys) if (!decimals.has(c)) throw new ValidationError(`Currency ${c} is not available for the demo`);

  const today = todayInTz(real.timezone);
  const plan = buildDemoPlan(today);

  const fx = buildDemoFx(base, [c1, c2], plan.monthStarts, today);
  await db
    .insert(fxRate)
    .values(fx.map((r) => ({ ...r, source: "auto" as const })))
    .onConflictDoNothing();

  const dec = (code: string) => decimals.get(code)!;
  const major = (usd: number, code: string) => (usd / usdPer(code)).toFixed(dec(code));
  const minorOf = (usd: number, code: string) => {
    const v = toMinor(major(Math.abs(usd), code), dec(code));
    return v > 0n ? v : 1n;
  };

  await applyStarterTemplate(dctx, {});
  const cats = await db
    .select({ id: category.id, name: category.name, parentId: category.parentId })
    .from(category)
    .where(and(eq(category.householdId, dctx.householdId), isNull(category.deletedAt)));
  const catId = (name: string | null) => {
    if (!name) return null;
    const c = cats.find((x) => x.name === name && x.parentId) ?? cats.find((x) => x.name === name);
    if (!c) throw new NotFoundError(`Demo category ${name} missing`);
    return c.id;
  };

  const acct = new Map<DemoAccountKey, { id: string; ccy: string }>();
  for (const spec of plan.accounts) {
    const ccy = ccys[spec.ccy]!;
    const e = spec.extra ?? {};
    const row = await createAccount(dctx, {
      name: spec.name,
      type: spec.type,
      currency: ccy,
      institution: e.institution,
      openingBalance: major(spec.openingUsd, ccy),
      openingBalanceDate: plan.startDate,
      apr: e.apr,
      creditLimit: e.creditLimitUsd !== undefined ? major(e.creditLimitUsd, ccy) : undefined,
      statementDay: e.statementDay,
      dueDay: e.dueDay,
      loanTermMonths: e.loanTermMonths,
      loanStartDate: e.loanTermMonths ? plan.startDate : undefined,
      loanPaymentAmount: e.loanPaymentUsd !== undefined ? major(e.loanPaymentUsd, ccy) : undefined,
    });
    acct.set(spec.key, { id: row.id, ccy });
  }

  const txIds = new Map<string, { id: string }>();
  for (const ev of plan.events) {
    if (ev.kind === "tx") {
      const a = acct.get(ev.account)!;
      const sign = ev.usd < 0 ? -1n : 1n;
      const row = await createTransaction(dctx, {
        accountId: a.id,
        date: ev.date,
        amount: sign * minorOf(ev.usd, a.ccy),
        categoryId: catId(ev.category),
        payeeName: ev.payee,
        notes: ev.notes,
      });
      if (ev.key) txIds.set(ev.key, { id: row.id });
    } else if (ev.kind === "refund") {
      const orig = txIds.get(ev.ofKey);
      if (!orig) continue;
      const origAcct = plan.events.find((x) => x.kind === "tx" && x.key === ev.ofKey);
      const ccy = origAcct && origAcct.kind === "tx" ? acct.get(origAcct.account)!.ccy : base;
      await createRefund(dctx, { originalId: orig.id, amount: minorOf(ev.usd, ccy), date: ev.date });
    } else {
      const from = acct.get(ev.from)!;
      const to = acct.get(ev.to)!;
      await createTransfer(dctx, {
        fromAccountId: from.id,
        toAccountId: to.id,
        date: ev.date,
        amountFrom: minorOf(ev.usd, from.ccy),
        amountTo: from.ccy === to.ccy ? undefined : minorOf(ev.usd, to.ccy),
      });
    }
  }

  const b = await createBudget(dctx, { name: plan.budgetName, method: "limits", periodType: "monthly", isDefault: true });
  for (const line of plan.budgetLines) {
    const categoryId = catId(line.category)!;
    await setBudgetCategory(dctx, { budgetId: b.id, categoryId, rolloverMode: line.rollover });
    for (const ms of plan.monthStarts) {
      await setAllocation(dctx, { budgetId: b.id, categoryId, periodStart: ms, amount: minorOf(line.usd, base) });
    }
  }

  // Flag every demo row. Scoped to the demo household only.
  await db.update(transaction).set({ isDemo: true }).where(eq(transaction.householdId, dctx.householdId));
  await db.update(account).set({ isDemo: true }).where(eq(account.householdId, dctx.householdId));
}
