import type { Context } from "@/server/context";
import { getAccountBalances, netWorth } from "@/server/services/accounts";
import { getBudgetStatus, listBudgets } from "@/server/services/budgets";
import { getHousehold } from "@/server/services/household";
import { incomeVsExpenses, recentTransactions, spendingByCategory } from "@/server/services/reports";
import type { DashboardData } from "./registry";
import { resolvePeriod, type PeriodValue } from "./period";

/** Everything the widgets need for one period. Server only. */
export async function loadDashboardData(ctx: Context, periodValue: PeriodValue): Promise<DashboardData> {
  const hh = await getHousehold(ctx, {});
  const period = resolvePeriod(periodValue, hh.timezone, hh.firstDayOfWeek);
  const range = { dateFrom: period.dateFrom, dateTo: period.dateTo };

  const [nw, balances, spending, income, recent, budgets] = await Promise.all([
    netWorth(ctx, {}),
    getAccountBalances(ctx, {}),
    spendingByCategory(ctx, range),
    incomeVsExpenses(ctx, { ...range, granularity: period.granularity }),
    recentTransactions(ctx, { limit: 8 }),
    listBudgets(ctx, {}),
  ]);

  let budget: DashboardData["budget"] = null;
  const first = budgets[0];
  if (first) {
    const st = await getBudgetStatus(ctx, { budgetId: first.id });
    budget = {
      name: first.name,
      periodLabel: `${st.period.start} to ${st.period.end}`,
      overallPct: st.overall.pct,
      lines: st.categories.map((c) => ({
        name: c.name,
        budgetMinor: (c.allocated + c.carriedIn + c.movesIn - c.movesOut).toString(),
        carriedInMinor: c.carriedIn.toString(),
        spentMinor: c.spent.toString(),
        availableMinor: c.available.toString(),
        pct: c.pct,
      })),
    };
  }

  return {
    base: { code: hh.baseCurrency, decimals: hh.baseCurrencyDecimals },
    period,
    netWorth: nw,
    balances: balances.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      baseAvailableMinor: a.baseAvailableMinor,
      isLiability: a.isLiability,
      includeInNetWorth: a.includeInNetWorth,
    })),
    spending: { total: spending.total, items: spending.items },
    income: { granularity: income.granularity, points: income.points },
    budget,
    recent: recent.map((t) => ({
      id: t.id,
      date: t.date,
      amountMinor: t.amountMinor,
      currency: t.currency,
      decimals: t.decimals,
      payee: t.payee,
      categoryName: t.categoryName,
      accountName: t.accountName,
    })),
  };
}
