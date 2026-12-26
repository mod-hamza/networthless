import type { AccountType } from "@/db/schema/accounts";
import { CURRENCIES } from "@/db/currencies";

/** Plain module: safe to import from server pages and client components. */

export type AccountFormValues = {
  name: string;
  type: AccountType;
  currency: string;
  openingBalance: string;
  openingBalanceDate: string;
  institution: string;
  color: string;
  includeInNetWorth: boolean;
  agentVisible: boolean;
  apr: string;
  loanTermMonths: string;
  loanPaymentAmount: string;
  loanStartDate: string;
  statementDay: string;
  dueDay: string;
  creditLimit: string;
};

export const EMPTY_FORM: AccountFormValues = {
  name: "",
  type: "bank",
  currency: "USD",
  openingBalance: "",
  openingBalanceDate: "",
  institution: "",
  color: "#10b981",
  includeInNetWorth: true,
  agentVisible: true,
  apr: "",
  loanTermMonths: "",
  loanPaymentAmount: "",
  loanStartDate: "",
  statementDay: "",
  dueDay: "",
  creditLimit: "",
};

export const TYPE_LABELS: Record<AccountType, string> = {
  cash: "Cash",
  bank: "Bank",
  credit_card: "Credit card",
  loan: "Loan",
  mortgage: "Mortgage",
  investment: "Investment",
  crypto: "Crypto",
  asset: "Asset",
};

export const ACCOUNT_TYPE_OPTIONS: { value: AccountType; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "bank", label: "Bank (checking or savings)" },
  { value: "credit_card", label: "Credit card" },
  { value: "loan", label: "Loan" },
  { value: "mortgage", label: "Mortgage" },
  { value: "investment", label: "Investment" },
  { value: "crypto", label: "Crypto" },
  { value: "asset", label: "Other asset" },
];

/** Display order of type groups on /accounts. */
export const ACCOUNT_GROUPS: { label: string; types: readonly AccountType[] }[] = [
  { label: "Cash", types: ["cash"] },
  { label: "Bank", types: ["bank"] },
  { label: "Credit cards", types: ["credit_card"] },
  { label: "Loans", types: ["loan", "mortgage"] },
  { label: "Investments", types: ["investment"] },
  { label: "Crypto", types: ["crypto"] },
  { label: "Assets", types: ["asset"] },
];

export const COMMON_CURRENCIES = [
  "USD", "EUR", "GBP", "AED", "SAR", "EGP", "CAD", "AUD", "CHF", "JPY", "INR", "CNY",
  "KWD", "QAR", "TRY", "SGD", "HKD", "NZD", "SEK", "NOK", "DKK", "ZAR", "MXN", "BRL",
];

const DECIMALS = new Map(CURRENCIES.map((c) => [c.code, c.decimals]));

/**
 * Minor-unit count for sync/client use. Reads the same table that seeds the currency
 * table (src/db/currencies.ts); servers that need DB truth call listCurrencies. Falls back to 2.
 */
export function isoDecimals(code: string): number {
  return DECIMALS.get(code) ?? 2;
}

/** Percent of credit limit in use. Null when no limit. Owed = negative available balance. */
export function utilization(availableMinor: string, limit: bigint | null): number | null {
  if (limit === null || limit <= 0n) return null;
  const owed = -BigInt(availableMinor);
  return owed <= 0n ? 0 : Number((owed * 10000n) / limit) / 100;
}
