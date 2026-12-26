import Decimal from "decimal.js";
import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { currency, fxRate } from "@/db/schema/money";
import { convert } from "@/lib/money";
import { ValidationError } from "./errors";

export type ResolvedRate = { rate: string; rateDate: string; source: "auto" };

/**
 * Rate (units of `to` per 1 unit of `from`) from fx_rate: nearest row on or before `date`.
 * Same currency = "1". Falls back to the inverse pair (1/rate). Throws ValidationError if none.
 */
export async function resolveRate(
  tx: Tx,
  args: { from: string; to: string; date: string; householdId?: string },
): Promise<ResolvedRate> {
  const { from, to, date, householdId } = args;
  if (from === to) return { rate: "1", rateDate: date, source: "auto" };

  // Global rows plus this household's overrides; on the same date the household row wins.
  const scope = householdId
    ? or(isNull(fxRate.householdId), eq(fxRate.householdId, householdId))
    : isNull(fxRate.householdId);
  const [direct] = await tx
    .select({ rate: fxRate.rate, date: fxRate.date })
    .from(fxRate)
    .where(and(scope, eq(fxRate.from, from), eq(fxRate.to, to), lte(fxRate.date, date)))
    .orderBy(desc(fxRate.date), sql`${fxRate.householdId} is null`)
    .limit(1);
  const [inverse] = await tx
    .select({ rate: fxRate.rate, date: fxRate.date })
    .from(fxRate)
    .where(and(scope, eq(fxRate.from, to), eq(fxRate.to, from), lte(fxRate.date, date)))
    .orderBy(desc(fxRate.date), sql`${fxRate.householdId} is null`)
    .limit(1);

  // Prefer the fresher row; direct wins ties.
  if (direct && (!inverse || direct.date >= inverse.date)) {
    return { rate: new Decimal(direct.rate).toFixed(), rateDate: direct.date, source: "auto" };
  }
  if (inverse) {
    const r = new Decimal(inverse.rate);
    if (r.isZero()) throw new ValidationError(`No FX rate for ${from}->${to} on/before ${date}`);
    return { rate: new Decimal(1).div(r).toDecimalPlaces(12).toFixed(), rateDate: inverse.date, source: "auto" };
  }
  throw new ValidationError(`No FX rate for ${from}->${to} on/before ${date}`);
}

/** Decimal places for currency codes. Throws ValidationError for unknown codes. */
export async function currencyDecimals(tx: Tx, codes: string[]): Promise<Map<string, number>> {
  const uniq = [...new Set(codes)];
  const rows = await tx.select().from(currency).where(inArray(currency.code, uniq));
  const map = new Map(rows.map((r) => [r.code, r.decimals]));
  for (const c of uniq) if (!map.has(c)) throw new ValidationError(`Unknown currency ${c}`);
  return map;
}

/** Convert minor units of `fromCcy` into base currency using `rate`. Half-even. */
export async function toBase(
  amountMinor: bigint,
  fromCcy: string,
  baseCcy: string,
  rate: string,
  tx: Tx,
): Promise<bigint> {
  if (fromCcy === baseCcy) return amountMinor;
  const d = await currencyDecimals(tx, [fromCcy, baseCcy]);
  return convert(amountMinor, d.get(fromCcy)!, d.get(baseCcy)!, rate);
}
