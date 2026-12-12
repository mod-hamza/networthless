import { getContext } from "@/server/auth/session";
import { goalFormOptions, listGoals, refreshGoalMilestones } from "@/server/services/goals";
import { GoalsView, type GoalDTO } from "./goals-view";

export const metadata = { title: "Goals" };

export default async function GoalsPage() {
  const ctx = await getContext();
  // Linked goals move with the account, so check their milestones whenever the page opens. Viewers just skip it.
  try {
    await refreshGoalMilestones(ctx, {});
  } catch {
    /* read-only role */
  }
  const [goals, options] = await Promise.all([listGoals(ctx, {}), goalFormOptions(ctx, {})]);
  const dtos: GoalDTO[] = goals.map((g) => ({
    id: g.id,
    name: g.name,
    status: g.status,
    currency: g.currency,
    decimals: g.currencyDecimals,
    deadline: g.deadline,
    linked: g.linked,
    targetMinor: g.targetAmount.toString(),
    savedMinor: g.savedMinor.toString(),
    progressBps: g.progressBps,
    requiredMonthlyMinor: g.requiredMonthly?.toString() ?? null,
    monthlyPaceMinor: g.monthlyPace.toString(),
    projected: g.projected,
  }));
  return (
    <GoalsView
      goals={dtos}
      baseCurrency={options.baseCurrency}
      baseDecimals={options.baseDecimals}
      accounts={options.accounts}
    />
  );
}
