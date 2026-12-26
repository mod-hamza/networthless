import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import { account } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { currency, fxRate } from "@/db/schema/money";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { OpenErApiProvider, type FxRateProvider } from "../providers/fx";
import { defineService } from "../service";

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const CODE = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code");
const RATE_INPUT = z.string().trim().regex(/^\d+(\.\d{1,12})?$/, "Rate must be a positive decimal");
const RATE_INTERNAL = /^\d+(\.\d+)?$/;

/** Provider used by refreshRates. Swap with setFxProvider (tests or alternate source). */
let activeProvider: FxRateProvider = new OpenErApiProvider();
export function setFxProvider(p: FxRateProvider | null) {
  activeProvider = p ?? new OpenErApiProvider();
}

function parseRate(raw: string): Decimal {
  if (!RATE_INTERNAL.test(raw)) throw new ValidationError("Rate must be a positive decimal");
  const d = new D(raw);
  if (d.isZero()) throw new ValidationError("Rate must be greater than zero");
  return d;
}

/**
 * Fetch latest rates for household base currency. Stores base->X and the inverse X->base
 * for every X used by a household account. Rows with source 'manual' are never overwritten.
 * Writes global rows (household_id NULL); household manual overrides live in separate rows.
 */
export const refreshRates = defineService({
  name: "fx.refresh",
  action: "fx_rate.refresh",
  input: z.object({}),
  write: true,
  async handler(ctx, _input, tx, { record }) {
    const [hh] = await tx
      .select({ base: household.baseCurrency })
      .from(household)
      .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
    if (!hh) throw new NotFoundError("Household not found");
    const base = hh.base;

    const used = await tx
      .selectDistinct({ code: account.currency })
      .from(account)
      .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
    const targets = [...new Set(used.map((r) => r.code))].filter((c) => c !== base).sort();

    const latest = await activeProvider.fetchLatest(base);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(latest.date)) throw new ValidationError("Rate provider returned an invalid date");

    const missing: string[] = [];
    const pairs: { code: string; rate: string; inverse: string }[] = [];
    for (const code of targets) {
      const raw = latest.rates[code];
      if (raw === undefined) {
        missing.push(code);
        continue;
      }
      const r = parseRate(raw);
      pairs.push({
        code,
        rate: r.toFixed(12),
        inverse: new D(1).div(r).toDecimalPlaces(12, Decimal.ROUND_HALF_EVEN).toFixed(12),
      });
    }
    if (pairs.length === 0) return { date: latest.date, provider: activeProvider.name, changed: 0, missing };

    const codes = pairs.map((p) => p.code);
    const existing = await tx
      .select()
      .from(fxRate)
      .where(
        and(
          isNull(fxRate.householdId),
          eq(fxRate.date, latest.date),
          or(
            and(eq(fxRate.from, base), inArray(fxRate.to, codes)),
            and(eq(fxRate.to, base), inArray(fxRate.from, codes)),
          ),
        ),
      );
    const before = new Map(existing.map((r) => [`${r.from}>${r.to}`, r]));

    const values = pairs.flatMap((p) => [
      { date: latest.date, from: base, to: p.code, rate: p.rate, source: "auto" as const },
      { date: latest.date, from: p.code, to: base, rate: p.inverse, source: "auto" as const },
    ]);
    const changedRows = await tx
      .insert(fxRate)
      .values(values)
      .onConflictDoUpdate({
        target: [fxRate.date, fxRate.from, fxRate.to],
        targetWhere: sql`${fxRate.householdId} is null`,
        set: { rate: sql`excluded.rate`, source: "auto" },
        setWhere: and(eq(fxRate.source, "auto"), ne(fxRate.rate, sql`excluded.rate`)),
      })
      .returning();

    for (const row of changedRows) {
      const prev = before.get(`${row.from}>${row.to}`) ?? null;
      await record("fx_rate", row.id, prev ? "update" : "create", prev, row);
    }
    return { date: latest.date, provider: activeProvider.name, changed: changedRows.length, missing };
  },
});

/** Household-scoped manual override for one pair on one date. Owner/admin only. Wins over global rows, never overwritten by refreshRates. */
export const setManualRate = defineService({
  name: "fx.setManualRate",
  action: "fx_rate.write",
  input: z.object({ date: ISO_DATE, from: CODE, to: CODE, rate: RATE_INPUT }),
  write: true,
  async handler(ctx, input, tx, { record }) {
    if (ctx.role !== "owner" && ctx.role !== "admin") {
      throw new ForbiddenError("Only owners and admins can set manual rates");
    }
    if (input.from === input.to) throw new ValidationError("Currencies must differ");
    const r = parseRate(input.rate);
    for (const code of [input.from, input.to]) {
      const [c] = await tx.select({ code: currency.code }).from(currency).where(eq(currency.code, code));
      if (!c) throw new ValidationError("Unknown currency");
    }

    const [prev] = await tx
      .select()
      .from(fxRate)
      .where(
        and(
          eq(fxRate.householdId, ctx.householdId),
          eq(fxRate.date, input.date),
          eq(fxRate.from, input.from),
          eq(fxRate.to, input.to),
        ),
      );
    const [after] = await tx
      .insert(fxRate)
      .values({
        householdId: ctx.householdId,
        date: input.date,
        from: input.from,
        to: input.to,
        rate: r.toFixed(12),
        source: "manual",
      })
      .onConflictDoUpdate({
        target: [fxRate.householdId, fxRate.date, fxRate.from, fxRate.to],
        targetWhere: sql`${fxRate.householdId} is not null`,
        set: { rate: r.toFixed(12), source: "manual" },
      })
      .returning();
    await record("fx_rate", after.id, prev ? "update" : "create", prev ?? null, after);
    return after;
  },
});

export const listRates = defineService({
  name: "fx.listRates",
  action: "fx_rate.read",
  input: z.object({
    from: CODE.optional(),
    to: CODE.optional(),
    dateFrom: ISO_DATE.optional(),
    dateTo: ISO_DATE.optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  }),
  write: false,
  async handler(ctx, input, tx) {
    // Global rows plus this household's overrides; per (date, pair) the household row wins.
    const rows = await tx
      .select({
        date: fxRate.date,
        from: fxRate.from,
        to: fxRate.to,
        rate: fxRate.rate,
        source: fxRate.source,
        householdId: fxRate.householdId,
      })
      .from(fxRate)
      .where(
        and(
          or(isNull(fxRate.householdId), eq(fxRate.householdId, ctx.householdId)),
          input.from ? eq(fxRate.from, input.from) : undefined,
          input.to ? eq(fxRate.to, input.to) : undefined,
          input.dateFrom ? gte(fxRate.date, input.dateFrom) : undefined,
          input.dateTo ? lte(fxRate.date, input.dateTo) : undefined,
        ),
      )
      .orderBy(desc(fxRate.date), asc(fxRate.from), asc(fxRate.to), sql`${fxRate.householdId} is null`);
    const seen = new Set<string>();
    const out: Omit<(typeof rows)[number], "householdId">[] = [];
    for (const row of rows) {
      const r = { date: row.date, from: row.from, to: row.to, rate: row.rate, source: row.source };
      const key = `${r.date}|${r.from}|${r.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= (input.limit ?? 1000)) break;
    }
    return out;
  },
});

/** Reference currencies (code, decimals, name, symbol), sorted by code. Global data, any member may read. */
export const listCurrencies = defineService({
  name: "currency.list",
  action: "currency.read",
  input: z.object({}),
  write: false,
  async handler(_ctx, _input, tx) {
    return tx.select().from(currency).orderBy(asc(currency.code));
  },
});
