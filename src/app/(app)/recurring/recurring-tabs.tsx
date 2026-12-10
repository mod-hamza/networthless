"use client";

import { useRouter } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BillsTab } from "./bills-tab";
import { InstallmentsTab } from "./installments-tab";
import { SubscriptionsTab } from "./subscriptions-tab";
import { TemplatesTab } from "./templates-tab";
import { UpcomingTab } from "./upcoming-tab";
import type { RecurringData, Tab } from "./types";

export function RecurringTabs({ tab, data }: { tab: Tab; data: RecurringData }) {
  const router = useRouter();

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => router.replace(`/recurring?tab=${v}`, { scroll: false })}
      className="space-y-4"
    >
      <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <TabsList className="w-max md:w-auto">
          <TabsTrigger value="upcoming">Upcoming</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          <TabsTrigger value="bills">Bills</TabsTrigger>
          <TabsTrigger value="subscriptions">Subscriptions</TabsTrigger>
          <TabsTrigger value="installments">Installments</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="upcoming">
        <UpcomingTab items={data.upcoming} accounts={data.accounts} today={data.today} />
      </TabsContent>
      <TabsContent value="templates">
        <TemplatesTab data={data} />
      </TabsContent>
      <TabsContent value="bills">
        <BillsTab bills={data.bills} accounts={data.accounts} today={data.today} />
      </TabsContent>
      <TabsContent value="subscriptions">
        <SubscriptionsTab subscriptions={data.subscriptions} totals={data.totals} suggestions={data.suggestions} />
      </TabsContent>
      <TabsContent value="installments">
        <InstallmentsTab plans={data.plans} accounts={data.accounts} baseCurrency={data.baseCurrency} today={data.today} />
      </TabsContent>
    </Tabs>
  );
}
