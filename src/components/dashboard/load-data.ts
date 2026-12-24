import type { Context } from "@/server/context";
import { getAccountBalances, netWorth } from "@/server/services/accounts";
import { getBudgetStatus, listBudgets } from "@/server/services/budgets";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { listBills } from "@/server/services/bills";
import { getHousehold } from "@/server/services/household";
import { runSavedReport, savedReportWidgets } from "@/server/services/report-definitions";
import { listTransactions } from "@/server/services/transactions";
import { incomeVsExpenses, recentTransactions, spendingByCategory } from "@/server/services/reports";
import type { DashboardData } from "./registry";
import { resolvePeriod, type PeriodValue } from "./period";

/** Everything the widgets need for one period. Server only. */
export async function loadDashboardData(ctx: Context, periodValue: PeriodValue): Promise<DashboardData> {
  const hh = await getHousehold(ctx, {});
  const period = resolvePeriod(periodValue, hh.timezone, hh.firstDayOfWeek);
  const range = { dateFrom: period.dateFrom, dateTo: period.dateTo };

  const [nw, balances, spending, income, recent, budgets, drafts, bills, savedList] = await Promise.all([
    netWorth(ctx, {}),
    getAccountBalances(ctx, {}),
    spendingByCategory(ctx, range),
    incomeVsExpenses(ctx, { ...range, granularity: period.granularity }),
    recentTransactions(ctx, { limit: 8 }),
    listBudgets(ctx, {}),
    listTransactions(ctx, { status: ["draft"], includeDrafts: true, limit: 1 }),
    listBills(ctx, {}),
    savedReportWidgets(ctx),
  ]);

  const savedReports: DashboardData["savedReports"] = [];
  for (const w of savedList.slice(0, 4)) {
    try {
      const { result } = await runSavedReport(ctx, w.id);
      savedReports.push({ id: w.id, name: w.name, chartType: w.chartType, result });
    } catch {
      /* a broken saved report must not take the dashboard down */
    }
  }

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
    reviewCount: drafts.total,
    bills: bills.slice(0, 5).map((b) => ({
      id: b.id,
      name: b.name,
      dueDate: b.dueDate,
      daysUntilDue: b.daysUntilDue,
      amount: b.amount.toString(),
      currency: b.currency,
      decimals: isoDecimals(b.currency),
      overdue: b.view === "overdue",
    })),
    savedReports,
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
