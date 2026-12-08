export type BalanceDTO = { currency: string; decimals: number; /** minor units; > 0 they owe you */ balance: string };

export type ContactDTO = { id: string; name: string; email: string | null; balances: BalanceDTO[] };

export type AccountOption = { id: string; name: string; currency: string };
export type CategoryOption = { id: string; name: string; depth: number };

export type LedgerEntryDTO = {
  kind: "expense" | "settlement";
  id: string;
  date: string;
  description: string;
  currency: string;
  decimals: number;
  delta: string;
  balanceAfter: string;
};

export type OutstandingDTO = {
  id: string;
  date: string;
  description: string;
  currency: string;
  decimals: number;
  expected: string;
};

export type CandidateDTO = { id: string; date: string; description: string; amount: string; currency: string; decimals: number };

export type ExpenseOption = { id: string; label: string; currency: string; decimals: number; amount: string };
