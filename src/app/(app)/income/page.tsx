import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { getBudgetStatus, listBudgets } from "@/server/services/budgets";
import { getHousehold } from "@/server/services/household";
import { expectedVsActual, listAllocationRules, listIncomeSources } from "@/server/services/income";
import { listTransactions } from "@/server/services/transactions";
import { periodDates } from "@/lib/dates";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { IncomeTabs, type IncomeProps } from "./income-tabs";

export const metadata = { title: "Income" };

export default async function IncomePage() {
  const ctx = await getContext();
  const household = await getHousehold(ctx, {});
  const period = periodDates("month", household.timezone);

  const [sources, variance, rules, accounts, budgets, recent] = await Promise.all([
    listIncomeSources(ctx, { includeInactive: true }),
    expectedVsActual(ctx, { period }),
    listAllocationRules(ctx, {}),
    listAccounts(ctx, {}),
    listBudgets(ctx, {}),
    listTransactions(ctx, { limit: 100, sortBy: "date", sortDir: "desc" }),
  ]);

  const budgetCategories: IncomeProps["budgetCategories"] = [];
  for (const b of budgets) {
    try {
      const status = await getBudgetStatus(ctx, { budgetId: b.id });
      for (const c of status.categories) {
        budgetCategories.push({ id: c.budgetCategoryId, label: `${b.name} / ${c.name}` });
      }
    } catch {
      // Budget without a readable period contributes no targets.
    }
  }

  const sourceNameById = new Map(sources.map((s) => [s.id, s.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Income" description="Where the money comes in, and where it goes next." />
      <IncomeTabs
        baseCurrency={household.baseCurrency}
        periodLabel={`${period.from} to ${period.to}`}
        sources={sources.map((s) => ({
          id: s.id,
          name: s.name,
          expectedAmount: s.expectedAmount?.toString() ?? null,
          currency: s.currency,
          decimals: isoDecimals(s.currency),
          accountId: s.accountId,
          frequency: s.frequency,
          intervalCount: s.intervalCount,
          dayOfMonth: s.dayOfMonth,
          isVariable: s.isVariable,
          active: s.active,
        }))}
        variance={variance.sources.map((v) => ({
          sourceId: v.sourceId,
          expected: v.expected.toString(),
          received: v.received.toString(),
          variance: v.variance.toString(),
          occurrences: v.occurrences,
          trailingAverage: v.trailingAverage?.toString() ?? null,
          transactionCount: v.transactionCount,
        }))}
        rules={rules.map((r) => ({
          id: r.id,
          incomeSourceId: r.incomeSourceId,
          name: r.name,
          mode: r.mode,
          enabled: r.enabled,
          targets: r.targets as IncomeProps["rules"][number]["targets"],
          sourceName: sourceNameById.get(r.incomeSourceId) ?? "Missing source",
        }))}
        accounts={accounts.map((a) => ({ id: a.id, label: a.name, currency: a.currency }))}
        budgetCategories={budgetCategories}
        recentIncome={recent.items
          .filter((t) => t.type === "income" && t.amount > 0n)
          .slice(0, 30)
          .map((t) => ({
            id: t.id,
            label: `${t.date} ${t.payeeName ?? t.rawPayee ?? "Income"}`,
            amount: t.amount.toString(),
            currency: t.currency,
            decimals: isoDecimals(t.currency),
          }))}
      />
    </div>
  );
}
