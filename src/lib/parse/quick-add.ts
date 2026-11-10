/**
 * Deterministic quick-add parser. No LLM, no I/O, never throws.
 * Example: "coffee 15 AED yesterday" with today 2026-03-10 gives amount "15", currency "AED", date "2026-03-09".
 */

export type QuickAddOptions = {
  /** Today as YYYY-MM-DD. Anchor for relative dates. */
  today: string;
  defaultCurrency: string;
  knownCurrencies: string[];
};

export type QuickAddResult = {
  /** Positive decimal string, e.g. "12000" or "4.50". */
  amount?: string;
  currency?: string;
  /** YYYY-MM-DD. Defaults to `today` when the text names no date. */
  date?: string;
  payee?: string;
  tags: string[];
  description: string;
  type: "expense" | "income";
  /** 0..1 heuristic: amount, currency, date and payee each add weight. */
  confidence: number;
};

const SYMBOL_CURRENCY: Record<string, string> = {
  "$": "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
};
const SYMBOL_RE = /[$€£¥₹]/;
const INCOME_WORDS = /\b(salary|income|refund)\b/i;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ISO_DATE_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const RELATIVE_WORD_RE = /\b(today|yesterday|tomorrow)\b/i;
const AGO_RE = /\b(\d+)\s+(day|week)s?\s+ago\b/i;
const WEEKDAY_RE = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;
const ON_THE_DAY_RE = /\bon the (\d{1,2})(?:st|nd|rd|th)?\b/i;
const PAYEE_RE = /(^|\s)@(?:"([^"]+)"|([\p{L}\p{N}_.&'-]+))/u;
const TAG_RE = /(^|\s)#([\p{L}\p{N}_-]+)/u;
const PLUS_RE = /(^|\s)\+(?=\d)/;
const AMOUNT_RE = /(?<![\w.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(k)?(?!\w)/gi;
const CODE_RE = /\b([A-Za-z]{3})\b/g;

const DAY_MS = 86_400_000;

/** Build YYYY-MM-DD from parts. Month index may be out of range (rolls over). Returns undefined if the day does not exist. */
function toYmd(year: number, monthIndex: number, day: number): string | undefined {
  const d = new Date(Date.UTC(year, monthIndex, day));
  if (d.getUTCDate() !== day) return undefined;
  return d.toISOString().slice(0, 10);
}

function parseYmd(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return toYmd(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) === s ? d : null;
}

function shiftDays(base: Date, days: number): string {
  return new Date(base.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Remove text at [idx, idx+len), keeping a space so neighbouring words stay apart. */
function cut(s: string, idx: number, len: number): string {
  return `${s.slice(0, idx)} ${s.slice(idx + len)}`;
}

/** "12" + frac ".5" scaled by 1000 gives "12500". String math, no floats. */
function scaleBy1000(int: string, fracDigits: string): string {
  const head = (int + fracDigits.slice(0, 3).padEnd(3, "0")).replace(/^0+(?=\d)/, "");
  const rest = fracDigits.slice(3);
  return rest ? `${head}.${rest}` : head;
}

function empty(): QuickAddResult {
  return { tags: [], description: "", type: "expense", confidence: 0 };
}

export function parseQuickAdd(text: string, opts: QuickAddOptions): QuickAddResult {
  try {
    return parseInternal(text, opts);
  } catch {
    return empty();
  }
}

function parseInternal(raw: string, opts: QuickAddOptions): QuickAddResult {
  let s = typeof raw === "string" ? raw : "";
  const known = new Set(opts.knownCurrencies.map((c) => c.toUpperCase()));
  const base = parseYmd(opts.today);

  // Payee: first @word or @"multi word". Extra payees are removed but ignored.
  let payee: string | undefined;
  let m: RegExpExecArray | null;
  while ((m = PAYEE_RE.exec(s))) {
    payee ??= (m[2] ?? m[3] ?? "").trim();
    s = cut(s, m.index, m[0].length);
  }

  // Tags: every #tag, lowercased, deduplicated.
  const tags: string[] = [];
  while ((m = TAG_RE.exec(s))) {
    const tag = (m[2] ?? "").toLowerCase();
    if (tag && !tags.includes(tag)) tags.push(tag);
    s = cut(s, m.index, m[0].length);
  }

  // Income: leading "+" sign, or income words (kept in description).
  const plus = PLUS_RE.test(s);
  if (plus) s = s.replace(PLUS_RE, "$1");
  const income = plus || INCOME_WORDS.test(s);

  // Dates: first match of each pattern wins; all matched text is removed.
  let date: string | undefined;
  let dateFound = false;
  const dateSteps: Array<[RegExp, (x: RegExpExecArray) => string | undefined]> = [
    [ISO_DATE_RE, (x) => toYmd(Number(x[1]), Number(x[2]) - 1, Number(x[3]))],
    [
      RELATIVE_WORD_RE,
      (x) => {
        const word = (x[1] ?? "").toLowerCase();
        const offset = word === "yesterday" ? -1 : word === "tomorrow" ? 1 : 0;
        return base ? shiftDays(base, offset) : undefined;
      },
    ],
    [
      AGO_RE,
      (x) => {
        const unit = (x[2] ?? "").toLowerCase() === "week" ? 7 : 1;
        return base ? shiftDays(base, -Number(x[1]) * unit) : undefined;
      },
    ],
    [
      WEEKDAY_RE,
      (x) => {
        if (!base) return undefined;
        const target = WEEKDAYS.indexOf((x[1] ?? "").toLowerCase());
        let diff = (base.getUTCDay() - target + 7) % 7;
        if (diff === 0) diff = 7; // most recent past, never today
        return shiftDays(base, -diff);
      },
    ],
    [
      ON_THE_DAY_RE,
      (x) => {
        const day = Number(x[1]);
        if (!base || day < 1 || day > 31) return undefined;
        const year = base.getUTCFullYear();
        const month = base.getUTCMonth();
        // This month if the day is not after today, else last month.
        return day <= base.getUTCDate() ? toYmd(year, month, day) : toYmd(year, month - 1, day);
      },
    ],
  ];
  for (const [re, toDate] of dateSteps) {
    const dm = re.exec(s);
    if (!dm) continue;
    if (!dateFound) {
      dateFound = true;
      date = toDate(dm);
    }
    s = cut(s, dm.index, dm[0].length);
  }
  if (date === undefined && base) date = opts.today;

  // Currency: known 3-letter code first, then symbol.
  let currency: string | undefined;
  let explicitCurrency = false;
  for (const cm of s.matchAll(CODE_RE)) {
    const code = (cm[1] ?? "").toUpperCase();
    if (known.has(code)) {
      currency = code;
      explicitCurrency = true;
      s = cut(s, cm.index ?? 0, cm[0].length);
      break;
    }
  }
  const symbol = SYMBOL_RE.exec(s);
  if (symbol) {
    const mapped = SYMBOL_CURRENCY[symbol[0]];
    if (currency === undefined && mapped && known.has(mapped)) {
      currency = mapped;
      explicitCurrency = true;
    }
    s = s.replace(/[$€£¥₹]/g, " ");
  }
  if (currency === undefined && opts.defaultCurrency) {
    currency = opts.defaultCurrency.toUpperCase();
  }

  // Amount: first positive number. Supports 1,234.50 and 12k.
  let amount: string | undefined;
  for (const am of s.matchAll(AMOUNT_RE)) {
    const int = (am[1] ?? "").replace(/,/g, "");
    const frac = am[2] ?? "";
    const value = am[3] ? scaleBy1000(int, frac.slice(1)) : int + frac;
    if (/[1-9]/.test(value)) {
      amount = value;
      s = cut(s, am.index ?? 0, am[0].length);
      break;
    }
  }

  const description = s.replace(/\s+/g, " ").replace(/^[\s,;:|-]+|[\s,;:|-]+$/g, "");
  const finalPayee = payee || description || undefined;

  let confidence = 0;
  if (amount) confidence += 0.5;
  if (explicitCurrency) confidence += 0.15;
  if (dateFound) confidence += 0.15;
  if (finalPayee) confidence += 0.2;

  const result: QuickAddResult = {
    tags,
    description,
    type: income ? "income" : "expense",
    confidence: Math.round(confidence * 100) / 100,
  };
  if (amount !== undefined) result.amount = amount;
  if (currency !== undefined) result.currency = currency;
  if (date !== undefined) result.date = date;
  if (finalPayee) result.payee = finalPayee;
  return result;
}
