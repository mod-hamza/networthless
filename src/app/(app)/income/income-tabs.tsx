"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AllocationPanel } from "./allocation-panel";
import { SourcesPanel } from "./sources-panel";

export type SourceItem = {
  id: string;
  name: string;
  expectedAmount: string | null;
  currency: string;
  decimals: number;
  accountId: string | null;
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  intervalCount: number;
  dayOfMonth: number | null;
  isVariable: boolean;
  active: boolean;
};

export type VarianceItem = {
  sourceId: string;
  expected: string;
  received: string;
  variance: string;
  occurrences: number;
  trailingAverage: string | null;
  transactionCount: number;
};

export type StoredTarget = {
  kind: "budget_category" | "goal" | "account";
  targetId: string;
  fixedAmount?: string;
  percent?: string;
};

export type RuleItem = {
  id: string;
  incomeSourceId: string;
  name: string;
  mode: "confirm" | "auto";
  enabled: boolean;
  targets: StoredTarget[];
  sourceName: string;
};

export type IncomeProps = {
  baseCurrency: string;
  periodLabel: string;
  sources: SourceItem[];
  variance: VarianceItem[];
  rules: RuleItem[];
  accounts: { id: string; label: string; currency: string }[];
  budgetCategories: { id: string; label: string }[];
  recentIncome: { id: string; label: string; amount: string; currency: string; decimals: number }[];
};

export function IncomeTabs(props: IncomeProps) {
  return (
    <Tabs defaultValue="sources" className="space-y-4">
      <TabsList className="grid w-full grid-cols-2 sm:w-auto sm:inline-grid">
        <TabsTrigger value="sources">Sources</TabsTrigger>
        <TabsTrigger value="allocation">Allocation</TabsTrigger>
      </TabsList>
      <TabsContent value="sources">
        <SourcesPanel
          sources={props.sources}
          variance={props.variance}
          baseCurrency={props.baseCurrency}
          periodLabel={props.periodLabel}
          accounts={props.accounts}
        />
      </TabsContent>
      <TabsContent value="allocation">
        <AllocationPanel
          sources={props.sources}
          rules={props.rules}
          accounts={props.accounts}
          budgetCategories={props.budgetCategories}
          recentIncome={props.recentIncome}
        />
      </TabsContent>
    </Tabs>
  );
}
