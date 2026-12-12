import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { listDebtPlans } from "@/server/services/debt-plans";
import { baselineForecast } from "@/server/services/forecast";
import { getHousehold } from "@/server/services/household";
import { listDebtAccounts } from "@/server/services/loans";
import { listTemplates } from "@/server/services/recurring";
import { listScenarios } from "@/server/services/scenarios";
import { type Adj, jsonSafe, toForecastDTO } from "./dto";
import { PlanningTabs } from "./planning-tabs";

export const metadata = { title: "Planning" };

type CatNode = { id: string; name: string; children: CatNode[] };
function flatten(nodes: CatNode[], prefix = ""): { id: string; name: string }[] {
  return nodes.flatMap((n) => [{ id: n.id, name: prefix + n.name }, ...flatten(n.children, `${prefix}${n.name} / `)]);
}

export default async function PlanningPage() {
  const ctx = await getContext();
  const [household, forecast, scenarios, plans, debts, accounts, tree, templates] = await Promise.all([
    getHousehold(ctx, {}),
    baselineForecast(ctx, { horizonMonths: 6 }),
    listScenarios(ctx, {}),
    listDebtPlans(ctx, {}),
    listDebtAccounts(ctx, {}),
    listAccounts(ctx, {}),
    listCategoryTree(ctx, { type: "expense" }),
    listTemplates(ctx, { includeInactive: false }),
  ]);

  return (
    <PlanningTabs
      baseCurrency={household.baseCurrency}
      baseDecimals={household.baseCurrencyDecimals}
      initialForecast={toForecastDTO(forecast)}
      scenarios={scenarios.map((s) => ({
        id: s.id,
        name: s.name,
        horizonMonths: s.horizonMonths as 3 | 6 | 12,
        adjustments: jsonSafe<Adj[]>(s.adjustments),
      }))}
      plans={plans.map((p) => ({
        id: p.id,
        name: p.name,
        strategy: p.strategy,
        extraAmount: p.extraAmount.toString(),
        accountIds: p.accountIds,
      }))}
      debts={debts.map((d) => ({ ...d, owed: d.owed.toString(), paymentAmount: d.paymentAmount?.toString() ?? null }))}
      cashAccounts={accounts
        .filter((a) => a.type === "cash" || a.type === "bank" || a.type === "credit_card")
        .map((a) => ({ id: a.id, name: a.name, currency: a.currency }))}
      categories={flatten(tree as unknown as CatNode[])}
      templates={templates.map((t) => ({ id: t.id, name: t.name }))}
    />
  );
}
