import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { account } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { userPreference } from "@/db/schema/reporting";
import { transaction } from "@/db/schema/transactions";
import { isValidTimezone } from "@/lib/dates";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { defineService } from "../service";
import { isDemoHousehold, mergePref } from "./demo";
import { updateHousehold } from "./household";

export const ONBOARDING_STEPS = [
  "welcome",
  "currency",
  "timezone",
  "accounts",
  "budget",
  "categories",
  "providers",
  "notifications",
  "finish",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

type OnboardingData = { step?: number; completed?: boolean };

/** Base currency is fixed once any non-deleted transaction exists (PRD 4.2, re-base is not built). */
export const isBaseCurrencyLocked = defineService({
  name: "onboarding.baseCurrencyLocked",
  action: "household.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const [row] = await tx
      .select({ id: transaction.id })
      .from(transaction)
      .where(and(eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)))
      .limit(1);
    return Boolean(row);
  },
});

export const getOnboardingState = defineService({
  name: "onboarding.get",
  action: "household.read",
  input: z.object({}),
  write: false,
  async handler(ctx, _input, tx) {
    const [pref] = await tx
      .select({ data: userPreference.data })
      .from(userPreference)
      .where(and(eq(userPreference.householdId, ctx.householdId), eq(userPreference.userId, ctx.userId)));
    const data = (pref?.data ?? {}) as { demo?: boolean; onboarding?: OnboardingData };
    const ob = data.onboarding ?? {};
    let completed = Boolean(ob.completed) || data.demo === true;
    if (!completed && !data.onboarding) {
      // Households that predate the wizard: any account means they are already set up.
      const [a] = await tx
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt)))
        .limit(1);
      completed = Boolean(a);
    }
    const stepIndex = Math.min(Math.max(ob.step ?? 0, 0), ONBOARDING_STEPS.length - 1);
    return { completed, step: stepIndex };
  },
});

export const saveOnboardingStep = defineService({
  name: "onboarding.saveStep",
  action: "household.read",
  input: z.object({ step: z.number().int().min(0).max(ONBOARDING_STEPS.length - 1) }),
  write: false,
  async handler(ctx, input) {
    if (await isDemoHousehold(ctx)) return { step: input.step };
    await mergePref(ctx.householdId, ctx.userId, { onboarding: { step: input.step, completed: false } });
    return { step: input.step };
  },
});

export const completeOnboarding = defineService({
  name: "onboarding.complete",
  action: "household.read",
  input: z.object({}),
  write: false,
  async handler(ctx) {
    await mergePref(ctx.householdId, ctx.userId, {
      onboarding: { step: ONBOARDING_STEPS.length - 1, completed: true },
    });
    return { completed: true };
  },
});

export const listCurrencies = defineService({
  name: "onboarding.listCurrencies",
  action: "household.read",
  input: z.object({}),
  write: false,
  async handler(_ctx, _input, tx) {
    return tx.select().from(currency).orderBy(asc(currency.code));
  },
});

/** Changes the base currency unless the household already has transactions. */
export const setBaseCurrency = defineService({
  name: "onboarding.setBaseCurrency",
  action: "household.update",
  input: z.object({ baseCurrency: z.string().trim().length(3).toUpperCase() }),
  write: true,
  async handler(ctx, input, tx) {
    if (ctx.role !== "owner" && ctx.role !== "admin") {
      throw new ForbiddenError("Only owners and admins can change household settings");
    }
    const [h] = await tx
      .select({ baseCurrency: household.baseCurrency })
      .from(household)
      .where(and(eq(household.id, ctx.householdId), isNull(household.deletedAt)));
    if (!h) throw new ValidationError("Household not found");
    if (h.baseCurrency === input.baseCurrency) return { baseCurrency: h.baseCurrency };
    const [t] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(transaction)
      .where(and(eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
    if ((t?.n ?? 0) > 0) throw new ConflictError("Base currency is locked after the first transaction");
    return { baseCurrency: input.baseCurrency };
  },
});

/** Household settings from the UI. Base currency goes through the lock check above. */
export async function saveHouseholdSettings(
  ctx: Parameters<typeof updateHousehold>[0],
  input: { name?: string; baseCurrency?: string; timezone?: string; firstDayOfWeek?: number },
) {
  if (input.timezone !== undefined && !isValidTimezone(input.timezone)) throw new ValidationError("Unknown time zone");
  if (input.baseCurrency !== undefined) await setBaseCurrency(ctx, { baseCurrency: input.baseCurrency });
  return updateHousehold(ctx, input);
}
