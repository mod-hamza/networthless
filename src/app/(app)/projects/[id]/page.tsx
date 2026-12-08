import { notFound } from "next/navigation";
import { getContext } from "@/server/auth/session";
import { NotFoundError } from "@/server/errors";
import { projectSummary } from "@/server/services/projects";
import { decimalsOf } from "../../budgets/dto";
import { ProjectView, type ProjectViewData } from "./project-view";

export const metadata = { title: "Project" };

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();

  let s;
  try {
    s = await projectSummary(ctx, { id });
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  // Charts show one currency: the budget's, else the biggest spent.
  const biggest = [...s.perCurrency].sort((a, b) => (a.spent < b.spent ? 1 : -1))[0]?.currency;
  const chartCurrency = s.budget?.currency ?? biggest ?? "USD";

  const data: ProjectViewData = {
    id: s.project.id,
    name: s.project.name,
    startDate: s.project.startDate,
    endDate: s.project.endDate,
    excludeFromBudgets: s.project.excludeFromBudgets,
    budget: s.budget ? { amount: s.budget.amount.toString(), currency: s.budget.currency, decimals: decimalsOf(s.budget.currency) } : null,
    spent: s.spent.toString(),
    pct: s.pct,
    perCurrency: s.perCurrency.map((c) => ({ currency: c.currency, decimals: decimalsOf(c.currency), spent: c.spent.toString() })),
    chartCurrency,
    chartDecimals: decimalsOf(chartCurrency),
    slices: s.byCategory
      .filter((c) => c.currency === chartCurrency && c.spent > 0n)
      .map((c) => ({
        categoryId: c.categoryId,
        name: c.name,
        color: c.color,
        amountMinor: c.spent.toString(),
        hasChildren: false,
      })),
    days: s.byDay.filter((d) => d.currency === chartCurrency).map((d) => ({ date: d.date, spentMinor: d.spent.toString() })),
  };

  return <ProjectView data={data} />;
}
