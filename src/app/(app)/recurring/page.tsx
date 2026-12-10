import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { RecurringTabs } from "./recurring-tabs";
import { loadRecurringData } from "./data";
import { parseTab } from "./types";

export const metadata = { title: "Recurring" };

export default async function RecurringPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const ctx = await getContext();
  const raw = await searchParams;
  const tab = parseTab(Array.isArray(raw.tab) ? raw.tab[0] : raw.tab);
  const data = await loadRecurringData(ctx);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Recurring"
        description="Things that happen again, so you do not have to remember them."
      />
      <RecurringTabs tab={tab} data={data} />
    </div>
  );
}
