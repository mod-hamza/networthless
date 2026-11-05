import Decimal from "decimal.js";

/**
 * Money primitives. Amounts are bigint minor units + currency code. Never floats.
 * Rounding: ROUND_HALF_EVEN (banker's rounding) everywhere, documented here and tested.
 */
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN, toExpNeg: -60, toExpPos: 60 });

export type CurrencyInfo = { code: string; decimals: number };

function pow10(n: number) {
  return new D(10).pow(n);
}

function assertDecimals(n: number) {
  if (!Number.isInteger(n) || n < 0 || n > 18) throw new RangeError(`Invalid decimals: ${n}`);
}

/** "12.345" with decimals=2 -> 1234n (half-even). Accepts decimal strings, numbers, Decimals. */
export function toMinor(amount: string | number | Decimal, decimals: number): bigint {
  assertDecimals(decimals);
  const d = new D(amount instanceof Decimal ? amount.toString() : amount);
  if (!d.isFinite()) throw new RangeError("Amount must be finite");
  return BigInt(d.mul(pow10(decimals)).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toFixed(0));
}

/** 1234n with decimals=2 -> "12.34". Exact decimal string, always `decimals` places. */
export function fromMinor(minor: bigint | string | number, decimals: number): string {
  assertDecimals(decimals);
  return new D(minor.toString()).div(pow10(decimals)).toFixed(decimals);
}

/** Locale formatting via Intl. Uses the exact decimal string, so large values do not lose precision. */
export function format(
  minor: bigint | string | number,
  currency: CurrencyInfo,
  opts: { locale?: string; signDisplay?: Intl.NumberFormatOptions["signDisplay"] } = {},
): string {
  const nf = new Intl.NumberFormat(opts.locale ?? "en-US", {
    style: "currency",
    currency: currency.code,
    currencyDisplay: "symbol",
    minimumFractionDigits: currency.decimals,
    maximumFractionDigits: currency.decimals,
    signDisplay: opts.signDisplay ?? "auto",
  });
  return nf.format(fromMinor(minor, currency.decimals) as unknown as number);
}

/**
 * Convert minor units between currencies.
 * rate = units of target currency per 1 unit of source currency (decimal string).
 * Result rounded half-even to the target's minor unit.
 */
export function convert(amountMinor: bigint, fromDecimals: number, toDecimals: number, rate: string): bigint {
  assertDecimals(fromDecimals);
  assertDecimals(toDecimals);
  const r = new D(rate);
  if (!r.isFinite() || r.isNegative()) throw new RangeError("Rate must be a non-negative finite decimal");
  const major = new D(amountMinor.toString()).div(pow10(fromDecimals));
  return BigInt(major.mul(r).mul(pow10(toDecimals)).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toFixed(0));
}
