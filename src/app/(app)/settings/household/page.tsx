import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";
import { isBaseCurrencyLocked, listCurrencies } from "@/server/services/onboarding";
import { HouseholdForm } from "./household-form";

export const metadata = { title: "Household" };
export const dynamic = "force-dynamic";

export default async function HouseholdPage() {
  const ctx = await getContext();
  const [h, currencies, locked] = await Promise.all([getHousehold(ctx, {}), listCurrencies(ctx, {}), isBaseCurrencyLocked(ctx, {})]);
  return (
    <div className="space-y-6">
      <PageHeader title="Household" description="The basics every total depends on." />
      <HouseholdForm
        name={h.name}
        baseCurrency={h.baseCurrency}
        timezone={h.timezone}
        firstDayOfWeek={h.firstDayOfWeek}
        locked={locked}
        canEdit={ctx.role === "owner" || ctx.role === "admin"}
        currencies={currencies.map((c) => ({ code: c.code, name: c.name }))}
      />
    </div>
  );
}
