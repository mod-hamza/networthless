import type { WidgetType } from "@/server/services/dashboard";

/** Client-safe widget metadata. Default sizes are on the 12-column grid. */
export const WIDGET_META: Record<WidgetType, { title: string; description: string; w: number; h: number; minW: number; minH: number }> = {
  "net-worth": { title: "Net worth", description: "Assets minus liabilities", w: 4, h: 3, minW: 3, minH: 2 },
  "account-balances": { title: "Account balances", description: "Every account, in your base currency", w: 8, h: 3, minW: 4, minH: 2 },
  "spending-donut": { title: "Spending by category", description: "Click a slice to drill down", w: 6, h: 6, minW: 4, minH: 5 },
  "income-expenses": { title: "Income vs expenses", description: "Bars with a net line", w: 6, h: 6, minW: 4, minH: 5 },
  "budget-bars": { title: "Budget vs actual", description: "First active budget, current period", w: 6, h: 6, minW: 4, minH: 4 },
  "recent-transactions": { title: "Recent transactions", description: "The latest activity", w: 6, h: 6, minW: 4, minH: 3 },
  "review-queue": { title: "Review queue", description: "Drafts waiting for a look", w: 4, h: 3, minW: 3, minH: 2 },
  "saved-reports": { title: "Saved reports", description: "Charts from your saved report definitions", w: 6, h: 7, minW: 4, minH: 5 },
  "upcoming-bills": { title: "Upcoming bills", description: "Obligations due soon", w: 8, h: 3, minW: 4, minH: 2 },
};
