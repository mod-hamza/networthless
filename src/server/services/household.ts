import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { currency } from "@/db/schema/money";
import { household } from "@/db/schema/identity";
import { transaction } from "@/db/schema/transactions";
import type { Tx } from "@/db";
import { isValidTimezone } from "@/lib/dates";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

/** The base currency is fixed once any non-deleted transaction exists. */
export async function hasTransactions(tx: Tx, householdId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: transaction.id })
    .from(transaction)
    .where(and(eq(transaction.householdId, householdId), isNull(transaction.deletedAt)))
    .limit(1);
  return Boolean(row);
}

const visible = (householdId: string) => and(eq(household.id, householdId), isNull(household.deletedAt));

export const getHousehold = defineService({
  name: "household.get",
  action: "household.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const [row] = await tx
      .select({ household, currencyDecimals: currency.decimals })
      .from(household)
      .leftJoin(currency, eq(currency.code, household.baseCurrency))
      .where(visible(ctx.householdId));
    if (!row) throw new NotFoundError("Household not found");
    return { ...row.household, baseCurrencyDecimals: row.currencyDecimals ?? 2 };
  },
});

export const updateHousehold = defineService({
  name: "household.update",
  action: "household.update",
  input: z.object({
    name: z.string().trim().min(1).max(80).optional(),
    baseCurrency: z.string().length(3).toUpperCase().optional(),
    timezone: z.string().min(1).max(64).optional(),
    firstDayOfWeek: z.number().int().min(0).max(6).optional(),
  }),
  write: true,
  async handler(ctx, input, tx, { record }) {
    if (ctx.role !== "owner" && ctx.role !== "admin") {
      throw new ForbiddenError("Only owners and admins can change household settings");
    }
    const [before] = await tx.select().from(household).where(visible(ctx.householdId));
    if (!before) throw new NotFoundError("Household not found");

    if (input.timezone !== undefined && !isValidTimezone(input.timezone)) {
      throw new ValidationError("Unknown time zone");
    }
    if (input.baseCurrency !== undefined && input.baseCurrency !== before.baseCurrency) {
      const [c] = await tx.select().from(currency).where(eq(currency.code, input.baseCurrency));
      if (!c) throw new ValidationError("Unknown currency");
      if (await hasTransactions(tx, ctx.householdId)) throw new ConflictError("Base currency is locked after the first transaction");
    }

    const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    if (Object.keys(patch).length === 0) return before;

    const [after] = await tx.update(household).set(patch).where(visible(ctx.householdId)).returning();
    await record("household", ctx.householdId, "update", before, after);
    return after;
  },
});
