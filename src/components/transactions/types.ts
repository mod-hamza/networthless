/** Plain serializable shapes shared by server pages and client components. Bigints travel as strings. */

export type StatusValue = "draft" | "pending" | "cleared";

export type SplitDTO = { id?: string; categoryId: string | null; amount: string; note: string | null };

export type TxRow = {
  id: string;
  date: string;
  accountId: string;
  accountName: string;
  payeeId: string | null;
  payeeName: string | null;
  rawPayee: string | null;
  amount: string;
  currency: string;
  amountBase: string;
  fxRate: string;
  fxRateSource: string;
  status: StatusValue;
  type: "expense" | "income" | "transfer";
  notes: string | null;
  transferId: string | null;
  refundOfTransactionId: string | null;
  linkedToTransactionId: string | null;
  deletedAt: string | null;
  splits: SplitDTO[];
  tagIds: string[];
};

export type LinkedTx = {
  id: string;
  date: string;
  accountId: string;
  amount: string;
  currency: string;
  type: string;
};

export type TxDetail = Omit<TxRow, "accountName" | "tagIds"> & {
  categorizationSource?: string | null;
  categorizationConfidence?: number | null;
  tags: { id: string; name: string }[];
  linked: {
    transferLegs: LinkedTx[];
    fees: LinkedTx[];
    refunds: LinkedTx[];
    linkedTo: LinkedTx | null;
    refundOf: LinkedTx | null;
  };
};

export type Lookups = {
  accounts: { id: string; name: string; currency: string; decimals: number }[];
  categories: { id: string; label: string; type: string }[];
  tags: { id: string; name: string }[];
  payees: { id: string; name: string }[];
  base: { currency: string; decimals: number };
  tz: string;
  firstDayOfWeek: number;
};

export type SavedViewDTO = { id: string; name: string; query: string };

export type ActionResult<T = object> = ({ ok: true } & T) | { error: string };
