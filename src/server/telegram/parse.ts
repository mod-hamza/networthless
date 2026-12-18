/** Deterministic quick-add parser (PRD 9.7 fallback). No LLM, no network. */

export type ParsedEntry = {
  /** Positive decimal string in major units, e.g. "12.50". */
  amount: string;
  /** ISO code when one was written (or implied by a symbol). */
  currency: string | null;
  /** YYYY-MM-DD */
  date: string;
  payee: string | null;
  tags: string[];
  income: boolean;
  /** Left-over words. */
  note: string | null;
};

const SYMBOLS: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR" };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "1,234.50", "12.5", "12" to a plain decimal string. Null when not an amount. */
function cleanAmount(raw: string): string | null {
  const s = raw.replace(/,/g, "");
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  return s;
}

export function parseQuickAdd(input: string, today: string): ParsedEntry | null {
  const words = input.trim().split(/\s+/).filter(Boolean);
  let amount: string | null = null;
  let currency: string | null = null;
  let date = today;
  let payee: string | null = null;
  let income = false;
  const tags: string[] = [];
  const rest: string[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const lower = w.toLowerCase();
    if (lower === "today") continue;
    if (lower === "yesterday") {
      date = addDays(today, -1);
      continue;
    }
    if (DATE_RE.test(w)) {
      date = w;
      continue;
    }
    if (w.startsWith("#") && w.length > 1) {
      tags.push(w.slice(1).toLowerCase());
      continue;
    }
    if (w.startsWith("@") && w.length > 1) {
      payee = w.slice(1).replace(/_/g, " ");
      continue;
    }
    if (lower === "income" || lower === "+income") {
      income = true;
      continue;
    }
    if (amount === null) {
      // "$12.50", "+12.50", "AED40"
      const m = /^([+-]?)([$€£₹]|[A-Za-z]{3})?([\d.,]+)([A-Za-z]{3})?$/.exec(w);
      if (m) {
        const num = cleanAmount(m[3]!);
        if (num) {
          const sym = m[2];
          const code = m[4];
          if (m[1] === "+") income = true;
          if (sym) currency = SYMBOLS[sym] ?? sym.toUpperCase();
          else if (code) currency = code.toUpperCase();
          amount = num;
          continue;
        }
      }
      // "12.50 USD" or "AED 40"
      const next = words[i + 1];
      const code3 = /^[A-Za-z]{3}$/;
      if (cleanAmount(w) && next && code3.test(next)) {
        amount = cleanAmount(w);
        currency = next.toUpperCase();
        i += 1;
        continue;
      }
      if (code3.test(w) && next && cleanAmount(next) && /^[A-Z]{3}$/.test(w)) {
        currency = w;
        amount = cleanAmount(next);
        i += 1;
        continue;
      }
    }
    rest.push(w);
  }
  if (amount === null || Number(amount) === 0) return null;
  if (!payee && rest.length) {
    payee = rest.join(" ").slice(0, 120);
    return { amount, currency, date, payee, tags, income, note: null };
  }
  return { amount, currency, date, payee, tags, income, note: rest.length ? rest.join(" ").slice(0, 300) : null };
}
