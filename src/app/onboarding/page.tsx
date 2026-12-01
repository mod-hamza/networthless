import { redirect } from "next/navigation";
import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { getHousehold } from "@/server/services/household";
import { getOnboardingState, isBaseCurrencyLocked, listCurrencies } from "@/server/services/onboarding";
import { Wizard } from "./wizard";

export const metadata = { title: "Set up" };
export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const ctx = await getContext();
  const state = await getOnboardingState(ctx, {});
  if (state.completed) redirect("/dashboard");
  const [household, currencies, locked, accounts] = await Promise.all([
    getHousehold(ctx, {}),
    listCurrencies(ctx, {}),
    isBaseCurrencyLocked(ctx, {}),
    listAccounts(ctx, {}),
  ]);
  return (
    <Wizard
      initialStep={state.step}
      baseCurrency={household.baseCurrency}
      timezone={household.timezone}
      firstDayOfWeek={household.firstDayOfWeek}
      currencyLocked={locked}
      currencies={currencies.map((c) => ({ code: c.code, name: c.name }))}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, currency: a.currency }))}
    />
  );
}
