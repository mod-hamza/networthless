import Decimal from "decimal.js";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account, LIABILITY_ACCOUNT_TYPES } from "@/db/schema/accounts";
import { currency as currencyTable } from "@/db/schema/money";
import { todayInTz } from "@/lib/dates";
import { addDays, addMonths, daysInMonth, diffDays, fmtDate, loanExtraPayment, parseDate, type LoanExtraResult } from "@/lib/engine";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { getAccountBalances } from "./accounts";
import { householdInfo } from "./networth";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/** APR is stored as a percent ("19.99"); the engines take basis points. */
export function aprToBps(apr: string | null | undefined): number | null {
  if (apr === null || apr === undefined) return null;
  return new Decimal(apr).mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
}

/** Amount owed per account (positive minor units, account currency), from the available balance. */
export async function owedByAccount(ctx: Context): Promise<Map<string, bigint>> {
  const { accounts } = await getAccountBalances(ctx, { includeArchived: true });
  return new Map(
    accounts.map((a) => {
      const v = BigInt(a.availableMinor);
      return [a.id, v < 0n ? -v : 0n] as const;
    }),
  );
}

export async function decimalsOf(tx: Tx, code: string): Promise<number> {
  const [c] = await tx.select({ d: currencyTable.decimals }).from(currencyTable).where(eq(currencyTable.code, code));
  if (!c) throw new ValidationError("Unknown currency");
  return c.d;
}

async function loadAccount(tx: Tx, ctx: Context, id: string) {
  const [a] = await tx
    .select()
    .from(account)
    .where(and(eq(account.id, id), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!a) throw new NotFoundError("Account not found");
  return a;
}

export type ExtraPaymentView = {
  accountId: string;
  currency: string;
  decimals: number;
  balance: bigint;
  payment: bigint;
  aprBps: number;
  today: string;
  result: LoanExtraResult;
  baselinePayoffDate: string | null;
  newPayoffDate: string | null;
};

export const simulateExtraPayment = defineService({
  name: "loan.simulateExtra",
  action: "loan.read",
  write: false,
  input: z.object({
    accountId: z.uuid(),
    extraMonthly: z.coerce.bigint().optional(),
    extraOneOff: z.object({ month: z.number().int().min(1).max(1200), amount: z.coerce.bigint() }).optional(),
    today: ISO_DATE.optional(),
  }),
  async handler(ctx, input, tx): Promise<ExtraPaymentView> {
    const a = await loadAccount(tx, ctx, input.accountId);
    if (a.type !== "loan" && a.type !== "mortgage") throw new ValidationError("Not a loan account");
    const aprBps = aprToBps(a.apr);
    if (aprBps === null) throw new ValidationError("Add an APR to this loan first");
    if (a.loanPaymentAmount === null || a.loanPaymentAmount <= 0n) throw new ValidationError("Add a payment amount to this loan first");
    const owed = (await owedByAccount(ctx)).get(a.id) ?? 0n;
    const today = input.today ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const result = loanExtraPayment({
      balance: owed,
      aprBps,
      payment: a.loanPaymentAmount,
      extraMonthly: input.extraMonthly,
      extraOneOff: input.extraOneOff,
    });
    return {
      accountId: a.id,
      currency: a.currency,
      decimals: await decimalsOf(tx, a.currency),
      balance: owed,
      payment: a.loanPaymentAmount,
      aprBps,
      today,
      result,
      baselinePayoffDate: result.baselineMonths === null ? null : addMonths(today, result.baselineMonths),
      newPayoffDate: result.newPayoffMonth === null ? null : addMonths(today, result.newPayoffMonth),
    };
  },
});

function clampDay(y: number, m: number, day: number): string {
  return fmtDate(y, m, Math.min(day, daysInMonth(y, m)));
}

/** Latest date <= `date` whose day-of-month is `day` (clamped to month end). */
function lastOnOrBefore(date: string, day: number): string {
  const { y, m } = parseDate(date);
  const c = clampDay(y, m, day);
  if (c <= date) return c;
  return m === 1 ? clampDay(y - 1, 12, day) : clampDay(y, m - 1, day);
}

/** Earliest date >= `date` whose day-of-month is `day` (clamped to month end). */
function nextOnOrAfter(date: string, day: number): string {
  const { y, m } = parseDate(date);
  const c = clampDay(y, m, day);
  if (c >= date) return c;
  return m === 12 ? clampDay(y + 1, 1, day) : clampDay(y, m + 1, day);
}

export type CardCycleView = {
  accountId: string;
  currency: string;
  decimals: number;
  today: string;
  /** Last statement date; the current cycle starts the day after. */
  lastStatementDate: string;
  nextStatementDate: string;
  nextDueDate: string;
  daysUntilDue: number;
  /** Purchases net of refunds since the last statement (positive = spent). */
  currentCycleSpend: bigint;
  /** Amount owed as of the last statement date. */
  statementBalance: bigint;
  /** Amount owed now. */
  balanceOwed: bigint;
  creditLimit: bigint | null;
  /** Owed / limit in basis points. null without a limit. */
  utilizationBps: number | null;
};

export const creditCardCycle = defineService({
  name: "loan.cardCycle",
  action: "loan.read",
  write: false,
  input: z.object({ accountId: z.uuid(), today: ISO_DATE.optional() }),
  async handler(ctx, input, tx): Promise<CardCycleView> {
    const a = await loadAccount(tx, ctx, input.accountId);
    if (a.type !== "credit_card") throw new ValidationError("Not a credit card");
    if (a.statementDay === null || a.dueDay === null) throw new ValidationError("Add a statement day and due day to this card first");
    const today = input.today ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const last = lastOnOrBefore(today, a.statementDay);
    const next = nextOnOrAfter(addDays(last, 1), a.statementDay);
    const nextDue = nextOnOrAfter(today, a.dueDay);

    const [row] = (await tx.execute(sql`
      select
        (coalesce(sum(t.amount) filter (where t.date <= ${last}::date), 0))::text as to_statement,
        (coalesce(sum(t.amount) filter (where t.date > ${last}::date and t.type <> 'transfer'), 0))::text as cycle_net
      from transaction t
      where t.household_id = ${ctx.householdId} and t.account_id = ${a.id} and t.deleted_at is null
        and t.status in ('pending', 'cleared')
    `)) as unknown as { to_statement: string; cycle_net: string }[];
    const opening = a.openingBalance;
    const owedAt = (sum: string) => {
      const v = opening + BigInt(sum);
      return v < 0n ? -v : 0n;
    };
    const balances = await owedByAccount(ctx);
    const owed = balances.get(a.id) ?? 0n;
    const spendRaw = -BigInt(row?.cycle_net ?? "0");
    const limit = a.creditLimit;
    return {
      accountId: a.id,
      currency: a.currency,
      decimals: await decimalsOf(tx, a.currency),
      today,
      lastStatementDate: last,
      nextStatementDate: next,
      nextDueDate: nextDue,
      daysUntilDue: diffDays(nextDue, today),
      currentCycleSpend: spendRaw > 0n ? spendRaw : 0n,
      statementBalance: owedAt(row?.to_statement ?? "0"),
      balanceOwed: owed,
      creditLimit: limit,
      utilizationBps: limit && limit > 0n ? Number((owed * 10_000n) / limit) : null,
    };
  },
});

export type DebtAccountView = {
  id: string;
  name: string;
  type: "credit_card" | "loan" | "mortgage";
  currency: string;
  decimals: number;
  owed: bigint;
  aprBps: number | null;
  paymentAmount: bigint | null;
};

/** Cards and loans with what is owed now, for pickers and the loan simulator. */
export const listDebtAccounts = defineService({
  name: "loan.listDebts",
  action: "loan.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx): Promise<DebtAccountView[]> {
    const rows = await tx
      .select({ a: account, decimals: currencyTable.decimals })
      .from(account)
      .innerJoin(currencyTable, eq(currencyTable.code, account.currency))
      .where(
        and(
          eq(account.householdId, ctx.householdId),
          isNull(account.deletedAt),
          eq(account.archived, false),
          inArray(account.type, [...LIABILITY_ACCOUNT_TYPES]),
        ),
      )
      .orderBy(asc(account.sortOrder), asc(account.name));
    const owed = await owedByAccount(ctx);
    return rows.map(({ a, decimals }) => ({
      id: a.id,
      name: a.name,
      type: a.type as DebtAccountView["type"],
      currency: a.currency,
      decimals,
      owed: owed.get(a.id) ?? 0n,
      aprBps: aprToBps(a.apr),
      paymentAmount: a.loanPaymentAmount,
    }));
  },
});
