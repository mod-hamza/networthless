/**
 * Data-egress control (PRD 3.3): what a third-party provider may see.
 * minimal  = payee + amount bucket only (default)
 * standard = minimal + date + notes
 * full     = standard + exact amount, currency and raw bank text
 */
export const EGRESS_LEVELS = ["minimal", "standard", "full"] as const;
export type EgressLevel = (typeof EGRESS_LEVELS)[number];
export const DEFAULT_EGRESS: EgressLevel = "minimal";

export const EGRESS_DESCRIPTIONS: Record<EgressLevel, string> = {
  minimal: "Payee name and a rough amount range. Nothing else leaves the server.",
  standard: "Payee, amount range, date and notes.",
  full: "Everything above plus exact amount, currency and raw bank text. Use for local models you trust.",
};

export function isEgressLevel(v: unknown): v is EgressLevel {
  return typeof v === "string" && (EGRESS_LEVELS as readonly string[]).includes(v);
}

const BUCKETS: { max: number; label: string }[] = [
  { max: 10, label: "under 10" },
  { max: 50, label: "10 to 50" },
  { max: 100, label: "50 to 100" },
  { max: 500, label: "100 to 500" },
  { max: 1000, label: "500 to 1,000" },
  { max: 5000, label: "1,000 to 5,000" },
];

/** Coarse magnitude label for an amount in minor units. Sign is ignored; currency is not revealed. */
export function bucketAmount(minor: bigint | number | string, decimals = 2): string {
  let abs = BigInt(minor);
  if (abs < 0n) abs = -abs;
  const major = Number(abs / 10n ** BigInt(decimals));
  for (const b of BUCKETS) if (major < b.max) return b.label;
  return "over 5,000";
}

export type EgressInput = {
  payee?: string | null;
  rawPayee?: string | null;
  amountMinor: bigint | number | string;
  decimals?: number;
  currency?: string;
  date?: string;
  notes?: string | null;
};

/** Returns only the fields the level allows. Keys absent from the result must never reach a prompt. */
export function applyEgress(level: EgressLevel, input: EgressInput): Record<string, string> {
  const out: Record<string, string> = {};
  const payee = input.payee?.trim() || input.rawPayee?.trim();
  if (payee) out.payee = payee;
  out.amountRange = bucketAmount(input.amountMinor, input.decimals ?? 2);
  if (level === "minimal") return out;
  if (input.date) out.date = input.date;
  if (input.notes?.trim()) out.notes = input.notes.trim();
  if (level === "standard") return out;
  out.amount = BigInt(input.amountMinor).toString();
  if (input.currency) out.currency = input.currency;
  if (input.rawPayee?.trim() && input.rawPayee.trim() !== payee) out.rawPayee = input.rawPayee.trim();
  return out;
}
