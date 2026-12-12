"use client";

import { PageHeader } from "@/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Adj, ForecastDTO } from "./dto";
import { DebtPanel, type DebtOption, type PlanDTO } from "./debt-panel";
import { ForecastPanel } from "./forecast-panel";
import { LoanPanel } from "./loan-panel";
import { ScenariosPanel, type ScenarioDTO } from "./scenarios-panel";
import type { Horizon } from "./ui";

export function PlanningTabs({
  baseCurrency,
  baseDecimals,
  initialForecast,
  scenarios,
  plans,
  debts,
  cashAccounts,
  categories,
  templates,
}: {
  baseCurrency: string;
  baseDecimals: number;
  initialForecast: ForecastDTO;
  scenarios: { id: string; name: string; horizonMonths: Horizon; adjustments: Adj[] }[];
  plans: PlanDTO[];
  debts: DebtOption[];
  cashAccounts: { id: string; name: string; currency: string }[];
  categories: { id: string; name: string }[];
  templates: { id: string; name: string }[];
}) {
  return (
    <div className="space-y-6">
      <PageHeader title="Planning" description="Forecasts, what-ifs and debt payoff. Guesses, but arithmetic ones." />
      <Tabs defaultValue="forecast">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="forecast">Forecast</TabsTrigger>
          <TabsTrigger value="scenarios">Scenarios</TabsTrigger>
          <TabsTrigger value="debt">Debt payoff</TabsTrigger>
          <TabsTrigger value="loans">Loans and cards</TabsTrigger>
        </TabsList>
        <TabsContent value="forecast">
          <ForecastPanel initial={initialForecast} />
        </TabsContent>
        <TabsContent value="scenarios">
          <ScenariosPanel
            baseCurrency={baseCurrency}
            baseDecimals={baseDecimals}
            saved={scenarios as ScenarioDTO[]}
            accounts={cashAccounts}
            categories={categories}
            templates={templates}
            debts={debts.map((d) => ({ id: d.id, name: d.name }))}
          />
        </TabsContent>
        <TabsContent value="debt">
          <DebtPanel debts={debts} plans={plans} baseDecimals={baseDecimals} baseCurrency={baseCurrency} />
        </TabsContent>
        <TabsContent value="loans">
          <LoanPanel debts={debts} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
