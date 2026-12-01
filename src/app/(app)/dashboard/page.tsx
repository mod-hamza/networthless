import { loadDashboardData } from "@/components/dashboard/load-data";
import { DashboardGrid } from "@/components/dashboard/dashboard-grid";
import { parsePeriod } from "@/components/dashboard/period";
import { PeriodSelector } from "@/components/dashboard/period-selector";
import { buildWidgetNodes } from "@/components/dashboard/registry";
import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { NotFoundError } from "@/server/errors";
import { getLayout } from "@/server/services/dashboard";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getContext();
  const period = parsePeriod(sp.period);
  const wanted = typeof sp.layout === "string" ? sp.layout : undefined;

  const [data, layout] = await Promise.all([
    loadDashboardData(ctx, period),
    getLayout(ctx, { layoutId: wanted }).catch((e) => (e instanceof NotFoundError ? getLayout(ctx, {}) : Promise.reject(e))),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="Your finances at a glance. There is not much to glance at."
        actions={<PeriodSelector value={period} />}
      />
      <DashboardGrid
        key={layout.activeId}
        initialItems={layout.items}
        layoutId={layout.activeId}
        layoutName={layout.name}
        layouts={layout.layouts}
        nodes={buildWidgetNodes(data)}
      />
    </div>
  );
}
