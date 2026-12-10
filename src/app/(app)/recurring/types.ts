export const TABS = ["upcoming", "templates", "bills", "subscriptions", "installments"] as const;
export type Tab = (typeof TABS)[number];

export function parseTab(v: string | undefined): Tab {
  return (TABS as readonly string[]).includes(v ?? "") ? (v as Tab) : "upcoming";
}

/** Select sentinel: Radix Select cannot use an empty string value. */
export const NONE = "__none__";

export type RecurringType = "income" | "expense" | "transfer";
export type Freq = "daily" | "weekly" | "monthly" | "yearly";
export type BillView = "upcoming" | "due" | "overdue" | "paid" | "skipped";

export type Rule = {
  freq: Freq;
  interval: number;
  byWeekday?: number[];
  /** 1..31, or -1 for the last day of the month. */
  byMonthDay?: number;
  start: string;
  until?: string;
  count?: number;
};

export type Opt = { id: string; label: string };
export type AccountOpt = { id: string; name: string; currency: string };

export type TemplateForm = {
  id?: string;
  name: string;
  type: RecurringType;
  freq: Freq;
  interval: number;
  weekday: number | null;
  monthDay: number | null;
  start: string;
  endMode: "never" | "date" | "count";
  until: string;
  count: number;
  /** Magnitude as a decimal string, e.g. "12.50". */
  amount: string;
  amountModel: "fixed" | "estimate";
  currency: string;
  accountId: string;
  toAccountId: string | null;
  categoryId: string | null;
  payeeId: string | null;
  notes: string;
  autoPost: boolean;
};

export type OccurrenceDTO = {
  id: string;
  templateId: string;
  name: string;
  type: RecurringType;
  dueDate: string;
  status: "scheduled" | "pending_confirm";
  overdue: boolean;
  /** Signed minor units. */
  amount: string;
  amountModel: "fixed" | "variable";
  currency: string;
  accountId: string;
  transferToAccountId: string | null;
  categoryId: string | null;
  payeeId: string | null;
  postingMode: "auto_post" | "confirm";
};

export type TemplateDTO = {
  id: string;
  name: string;
  type: RecurringType;
  /** Signed minor units. */
  amount: string;
  currency: string;
  amountModel: "fixed" | "variable";
  accountId: string;
  transferToAccountId: string | null;
  categoryId: string | null;
  payeeId: string | null;
  notes: string | null;
  postingMode: "auto_post" | "confirm";
  active: boolean;
  rule: Rule;
};

export type BillDTO = {
  id: string;
  templateId: string | null;
  name: string;
  dueDate: string;
  /** Positive minor units. */
  amount: string;
  currency: string;
  status: string;
  view: BillView;
  daysUntilDue: number;
  reminderLeadDays: number[];
  accountId: string | null;
  paidTransactionId: string | null;
};

export type PriceDTO = { effectiveDate: string; amount: string; currency: string };

export type SubscriptionDTO = {
  id: string;
  name: string;
  amount: string;
  currency: string;
  frequency: Freq;
  intervalCount: number;
  status: "active" | "paused" | "cancelled";
  nextChargeDate: string | null;
  monthly: string;
  yearly: string;
  prices: PriceDTO[];
};

export type SuggestionDTO = {
  payeeId: string;
  payeeName: string;
  amount: string;
  currency: string;
  frequency: "weekly" | "monthly" | "yearly";
  charges: number;
  lastChargeDate: string;
  nextChargeDate: string;
};

export type PaymentDTO = {
  id: string;
  sequence: number;
  dueDate: string;
  amount: string;
  status: "scheduled" | "paid" | "skipped";
};

export type PlanDTO = {
  id: string;
  name: string;
  totalAmount: string;
  currency: string;
  paymentCount: number;
  frequency: Freq;
  intervalCount: number;
  firstDate: string;
  feeAmount: string | null;
  paidCount: number;
  remainingBalance: string;
  nextPayment: PaymentDTO | null;
  payments: PaymentDTO[];
};

export type RecurringData = {
  today: string;
  baseCurrency: string;
  upcoming: OccurrenceDTO[];
  templates: TemplateDTO[];
  bills: BillDTO[];
  subscriptions: SubscriptionDTO[];
  totals: Record<string, { monthly: string; yearly: string }>;
  suggestions: SuggestionDTO[];
  plans: PlanDTO[];
  accounts: AccountOpt[];
  categories: Opt[];
  payees: Opt[];
};
