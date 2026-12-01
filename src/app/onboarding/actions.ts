"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { todayInTz } from "@/lib/dates";
import { ACCOUNT_TYPES } from "@/db/schema/accounts";
import { createAccount, listAccounts } from "@/server/services/accounts";
import { createBudget, listBudgets, updateBudget } from "@/server/services/budgets";
import { applyStarterTemplate } from "@/server/services/categories";
import { getHousehold } from "@/server/services/household";
import { completeOnboarding, saveHouseholdSettings, saveOnboardingStep } from "@/server/services/onboarding";

export type OnboardingResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function run<T extends object>(fn: () => Promise<T>): Promise<OnboardingResult<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function saveStepAction(step: number) {
  return run(async () => saveOnboardingStep(await getContext(), { step }));
}

export async function saveCurrencyAction(baseCurrency: string) {
  return run(async () => {
    await saveHouseholdSettings(await getContext(), { baseCurrency });
    return {};
  });
}

export async function saveRegionAction(timezone: string, firstDayOfWeek: number) {
  return run(async () => {
    await saveHouseholdSettings(await getContext(), { timezone, firstDayOfWeek });
    return {};
  });
}

export type NewAccountInput = { name: string; type: string; currency: string; openingBalance: string };

export async function addAccountAction(input: NewAccountInput) {
  return run(async () => {
    const type = (ACCOUNT_TYPES as readonly string[]).includes(input.type) ? (input.type as (typeof ACCOUNT_TYPES)[number]) : "bank";
    const row = await createAccount(await getContext(), {
      name: input.name,
      type,
      currency: input.currency,
      openingBalance: input.openingBalance.trim() === "" ? undefined : input.openingBalance.trim(),
    });
    return { account: { id: row.id, name: row.name, type: row.type, currency: row.currency } };
  });
}

export async function listAccountsAction() {
  const rows = await listAccounts(await getContext(), {});
  return rows.map((r) => ({ id: r.id, name: r.name, type: r.type, currency: r.currency }));
}

export async function saveBudgetAction(method: "tracking" | "limits" | "envelope", period: "monthly" | "weekly" | "biweekly" | "custom_day", day: number) {
  return run(async () => {
    const ctx = await getContext();
    const h = await getHousehold(ctx, {});
    const anchor = todayInTz(h.timezone);
    const fields =
      period === "biweekly"
        ? { periodType: period, periodAnchor: anchor }
        : period === "custom_day"
          ? { periodType: period, periodAnchorDay: Math.min(Math.max(Math.round(day) || 1, 1), 31) }
          : { periodType: period };
    const [existing] = await listBudgets(ctx, {});
    if (existing) {
      await updateBudget(ctx, { budgetId: existing.id, method, ...fields, isDefault: true });
    } else {
      await createBudget(ctx, { name: "Monthly budget", method, ...fields, isDefault: true });
    }
    return {};
  });
}

export async function applyStarterAction() {
  return run(async () => {
    const r = await applyStarterTemplate(await getContext(), {});
    return { created: (r as { created?: number }).created ?? 0 };
  });
}

export async function finishOnboardingAction() {
  return run(async () => {
    const r = await completeOnboarding(await getContext(), {});
    revalidatePath("/", "layout");
    return r;
  });
}
