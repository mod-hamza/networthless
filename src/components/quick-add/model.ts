import type { QuickAddAccount, QuickAddCategory, QuickAddEntryType } from "@/app/quick-add-actions";
import type { QuickAddResult } from "@/lib/parse/quick-add";

export type QuickAddForm = {
  accountId: string;
  amount: string;
  categoryId: string;
  payee: string;
  date: string;
  type: QuickAddEntryType;
};

export const NO_CATEGORY = "none";

export const EMPTY_FORM: QuickAddForm = {
  accountId: "",
  amount: "",
  categoryId: NO_CATEGORY,
  payee: "",
  date: "",
  type: "expense",
};

/** Browser-local calendar date as YYYY-MM-DD. */
export function todayLocal(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const LAST_ACCOUNT_KEY = "nw:quick-add:last-account";
const CELEBRATED_KEY = "nw:quick-add:celebrated";

/* Storage is a per-browser convenience. Every access may throw (private mode, blocked storage). */

export function readLastAccount(): string | null {
  try {
    return window.localStorage.getItem(LAST_ACCOUNT_KEY);
  } catch {
    return null;
  }
}

export function writeLastAccount(accountId: string): void {
  try {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
  } catch {
    // Storage unavailable: skip the convenience.
  }
}

/** True once per browser session (sessionStorage), then false. */
export function takeFirstAddCelebration(): boolean {
  try {
    if (window.sessionStorage.getItem(CELEBRATED_KEY)) return false;
    window.sessionStorage.setItem(CELEBRATED_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

export function categoriesFor(categories: QuickAddCategory[], type: QuickAddEntryType): QuickAddCategory[] {
  return categories.filter((c) => c.type === type);
}

/** Copy parsed text into the form. Switches account only when the parsed currency needs another one. */
export function applyParse(
  form: QuickAddForm,
  parsed: QuickAddResult,
  accounts: QuickAddAccount[],
  today: string,
  lastAccountId: string | null,
): QuickAddForm {
  const next: QuickAddForm = {
    ...form,
    amount: parsed.amount ?? "",
    date: parsed.date ?? today,
    payee: parsed.payee ?? "",
    type: parsed.type,
  };
  if (parsed.currency) {
    const current = accounts.find((a) => a.id === form.accountId);
    if (!current || current.currency !== parsed.currency) {
      const match =
        accounts.find((a) => a.currency === parsed.currency && a.id === lastAccountId) ??
        accounts.find((a) => a.currency === parsed.currency);
      if (match) next.accountId = match.id;
    }
  }
  return next;
}
