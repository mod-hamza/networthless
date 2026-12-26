import Decimal from "decimal.js";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account, LIABILITY_ACCOUNT_TYPES } from "@/db/schema/accounts";
import { fxRate } from "@/db/schema/money";
import { DEBT_STRATEGIES, debtPlan } from "@/db/schema/planning";
import { todayInTz } from "@/lib/dates";
import { addMonths, divHalfEven, monthlyInterest, simulatePayoff, type Debt, type PayoffResult, type Strategy } from "@/lib/engine";
import { convert, toMinor } from "@/lib/money";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { householdInfo } from "./networth";
import { aprToBps, decimalsOf, owedByAccount } from "./loans";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const NAME = z.string().trim().min(1, "Name is required").max(80);
const EXTRA = z.coerce.bigint().refine((v) => v >= 0n, "Extra amount cannot be negative");

type PlanRow = typeof debtPlan.$inferSelect;

const visible = (ctx: Context, id?: string) =>
  and(eq(debtPlan.householdId, ctx.householdId), isNull(debtPlan.deletedAt), id ? eq(debtPlan.id, id) : undefined);

async function loadPlan(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx.select().from(debtPlan).where(visible(ctx, id));
  if (!row) throw new NotFoundError("Debt plan not found");
  return row;
}

async function assertDebtAccounts(tx: Tx, ctx: Context, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) throw new ValidationError("Each debt can appear once");
  if (unique.length === 0) return;
  const rows = await tx
    .select({ id: account.id, type: account.type })
    .from(account)
    .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt), inArray(account.id, unique)));
  if (rows.length !== unique.length) throw new NotFoundError("Account not found");
  for (const r of rows) {
    if (!(LIABILITY_ACCOUNT_TYPES as readonly string[]).includes(r.type)) throw new ValidationError("Only cards and loans can be debts");
  }
}

const planFields = {
  name: NAME,
  strategy: z.enum(DEBT_STRATEGIES),
  extraAmount: EXTRA,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  /** In payment order when strategy = custom. */
  accountIds: z.array(z.uuid()).max(50),
};

export const createDebtPlan = defineService({
  name: "debtPlan.create",
  action: "debtPlan.create",
  write: true,
  input: z.object({ ...planFields, strategy: planFields.strategy.default("avalanche"), extraAmount: EXTRA.default(0n) }),
  async handler(ctx, input, tx, { record }) {
    await assertDebtAccounts(tx, ctx, input.accountIds);
    const cur = input.currency ?? (await householdInfo(tx, ctx.householdId)).base;
    await decimalsOf(tx, cur);
    const [row] = await tx
      .insert(debtPlan)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        strategy: input.strategy,
        extraAmount: input.extraAmount,
        currency: cur,
        accountIds: input.accountIds,
      })
      .returning();
    await record("debt_plan", row!.id, "create", null, row);
    return row!;
  },
});

export const updateDebtPlan = defineService({
  name: "debtPlan.update",
  action: "debtPlan.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: NAME.optional(),
    strategy: planFields.strategy.optional(),
    extraAmount: EXTRA.optional(),
    accountIds: planFields.accountIds.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadPlan(tx, ctx, input.id);
    if (input.accountIds) await assertDebtAccounts(tx, ctx, input.accountIds);
    const { id, ...rest } = input;
    const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (Object.keys(patch).length === 0) return before;
    const [after] = await tx.update(debtPlan).set(patch).where(visible(ctx, id)).returning();
    await record("debt_plan", id, "update", before, after);
    return after!;
  },
});

export const deleteDebtPlan = defineService({
  name: "debtPlan.delete",
  action: "debtPlan.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadPlan(tx, ctx, input.id);
    const [after] = await tx.update(debtPlan).set({ deletedAt: new Date() }).where(visible(ctx, input.id)).returning();
    await record("debt_plan", input.id, "delete", before, after);
    return after!;
  },
});

export const listDebtPlans = defineService({
  name: "debtPlan.list",
  action: "debtPlan.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    return tx.select().from(debtPlan).where(visible(ctx)).orderBy(asc(debtPlan.createdAt), asc(debtPlan.id));
  },
});

/** Latest rate for from -> to (direct, else inverse). */
export async function rateFor(tx: Tx, from: string, to: string, asOf: string, householdId?: string): Promise<string> {
  if (from === to) return "1";
  const scope = householdId
    ? or(isNull(fxRate.householdId), eq(fxRate.householdId, householdId))
    : isNull(fxRate.householdId);
  const [direct] = await tx
    .select({ rate: fxRate.rate })
    .from(fxRate)
    .where(and(scope, eq(fxRate.from, from), eq(fxRate.to, to), lte(fxRate.date, asOf)))
    .orderBy(desc(fxRate.date), sql`${fxRate.householdId} is null`)
    .limit(1);
  if (direct) return direct.rate;
  const [inverse] = await tx
    .select({ rate: fxRate.rate })
    .from(fxRate)
    .where(and(scope, eq(fxRate.from, to), eq(fxRate.to, from), lte(fxRate.date, asOf)))
    .orderBy(desc(fxRate.date), sql`${fxRate.householdId} is null`)
    .limit(1);
  if (inverse && !new Decimal(inverse.rate).isZero()) return new Decimal(1).div(inverse.rate).toFixed(12);
  throw new ValidationError(`No FX rate from ${from} to ${to}`);
}

export type MissingDebtInfo = { accountId: string; name: string; missing: ("apr" | "minPayment")[] };

export type DebtLine = {
  accountId: string;
  name: string;
  balance: bigint;
  aprBps: number;
  minPayment: bigint;
  payoffMonth: number | null;
  payoffDate: string | null;
  totalInterest: bigint;
  nonAmortizing: boolean;
  baselinePayoffMonth: number | null;
  baselinePayoffDate: string | null;
  baselineInterest: bigint;
};

export type DebtPlanRun = {
  today: string;
  currency: string;
  decimals: number;
  strategy: (typeof DEBT_STRATEGIES)[number];
  extraAmount: bigint;
  /** Debts with no APR or no minimum payment. The plan cannot run until these are filled in. */
  missing: MissingDebtInfo[];
  result: PayoffResult | null;
  debts: DebtLine[];
};

export const runDebtPlan = defineService({
  name: "debtPlan.run",
  action: "debtPlan.read",
  write: false,
  input: z.object({
    planId: z.uuid().optional(),
    strategy: planFields.strategy.optional(),
    extraAmount: EXTRA.optional(),
    accountIds: planFields.accountIds.optional(),
    currency: planFields.currency,
    today: ISO_DATE.optional(),
  }),
  async handler(ctx, input, tx): Promise<DebtPlanRun> {
    const info = await householdInfo(tx, ctx.householdId);
    const today = input.today ?? todayInTz(info.timezone);
    let plan: Pick<PlanRow, "strategy" | "extraAmount" | "currency" | "accountIds">;
    if (input.planId) {
      plan = await loadPlan(tx, ctx, input.planId);
    } else {
      plan = {
        strategy: input.strategy ?? "avalanche",
        extraAmount: input.extraAmount ?? 0n,
        currency: input.currency ?? info.base,
        accountIds: input.accountIds ?? [],
      };
    }
    // Inline overrides win over a saved plan, so the UI can try values before saving.
    if (input.planId) {
      if (input.strategy) plan = { ...plan, strategy: input.strategy };
      if (input.extraAmount !== undefined) plan = { ...plan, extraAmount: input.extraAmount };
      if (input.accountIds) plan = { ...plan, accountIds: input.accountIds };
    }
    if (plan.accountIds.length === 0) throw new ValidationError("Pick at least one debt");
    await assertDebtAccounts(tx, ctx, plan.accountIds);
    const planDecimals = await decimalsOf(tx, plan.currency);

    const accts = await tx
      .select()
      .from(account)
      .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt), inArray(account.id, plan.accountIds)));
    const byId = new Map(accts.map((a) => [a.id, a]));
    const owed = await owedByAccount(ctx);

    const missing: MissingDebtInfo[] = [];
    const debts: Debt[] = [];
    const names = new Map<string, string>();
    for (const id of plan.accountIds) {
      const a = byId.get(id)!;
      names.set(id, a.name);
      const balance = owed.get(id) ?? 0n;
      const aprBps = aprToBps(a.apr);
      const dec = await decimalsOf(tx, a.currency);
      let minPayment: bigint | null = null;
      if (a.type === "credit_card") {
        if (a.minPaymentRule && a.minPaymentValue !== null && aprBps !== null) {
          const v = new Decimal(a.minPaymentValue);
          if (a.minPaymentRule === "fixed") minPayment = toMinor(v.toString(), dec);
          else {
            const pct = divHalfEven(balance * BigInt(v.mul(10_000).toDecimalPlaces(0).toFixed(0)), 1_000_000n);
            minPayment = a.minPaymentRule === "percent" ? pct : pct + monthlyInterest(balance, aprBps);
          }
        }
      } else if (a.loanPaymentAmount !== null && a.loanPaymentAmount > 0n) {
        minPayment = a.loanPaymentAmount;
      }
      const gaps: ("apr" | "minPayment")[] = [];
      if (aprBps === null) gaps.push("apr");
      if (minPayment === null) gaps.push("minPayment");
      if (gaps.length > 0) {
        missing.push({ accountId: id, name: a.name, missing: gaps });
        continue;
      }
      let bal = balance;
      let min = minPayment!;
      if (a.currency !== plan.currency) {
        const rate = await rateFor(tx, a.currency, plan.currency, today, ctx.householdId);
        bal = convert(bal, dec, planDecimals, rate);
        min = convert(min, dec, planDecimals, rate);
      }
      debts.push({ id, balance: bal, aprBps: aprBps!, minPayment: min });
    }

    const base = { today, currency: plan.currency, decimals: planDecimals, strategy: plan.strategy, extraAmount: plan.extraAmount, missing };
    if (missing.length > 0 || debts.length === 0) return { ...base, result: null, debts: [] };

    const strategy: Strategy = plan.strategy === "custom" ? { order: plan.accountIds } : plan.strategy;
    const result = simulatePayoff(debts, strategy, plan.extraAmount);
    const baseById = new Map(result.baseline.debts.map((d) => [d.id, d]));
    const lines: DebtLine[] = result.debts.map((r) => {
      const d = debts.find((x) => x.id === r.id)!;
      const b = baseById.get(r.id)!;
      return {
        accountId: r.id,
        name: names.get(r.id) ?? "",
        balance: d.balance,
        aprBps: d.aprBps,
        minPayment: d.minPayment,
        payoffMonth: r.payoffMonth,
        payoffDate: r.payoffMonth === null ? null : addMonths(today, r.payoffMonth),
        totalInterest: r.totalInterest,
        nonAmortizing: r.nonAmortizing,
        baselinePayoffMonth: b.payoffMonth,
        baselinePayoffDate: b.payoffMonth === null ? null : addMonths(today, b.payoffMonth),
        baselineInterest: b.totalInterest,
      };
    });
    return { ...base, result, debts: lines };
  },
});
