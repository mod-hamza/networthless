import { fromMinor } from "@/lib/money";

/** Query-string keys of the transactions list. Plain module: server and client safe. */
export const LIST_KEYS = ["from", "to", "accounts", "categories", "payees", "tags", "status", "min", "max", "q", "sort", "dir", "page"] as const;

const LIST_FIELDS = {
  accountIds: "accounts",
  categoryIds: "categories",
  payeeIds: "payees",
  tagIds: "tags",
} as const;

/** Saved-view filter (service shape, amounts in base minor units) -> URL query string. */
export function viewToQuery(filter: unknown, sort: unknown, baseDecimals: number): string {
  const f = (filter ?? {}) as Record<string, unknown>;
  const p = new URLSearchParams();
  if (typeof f.dateFrom === "string") p.set("from", f.dateFrom);
  if (typeof f.dateTo === "string") p.set("to", f.dateTo);
  for (const [field, key] of Object.entries(LIST_FIELDS)) {
    const v = f[field];
    if (Array.isArray(v) && v.length) p.set(key, v.join(","));
  }
  if (Array.isArray(f.status) && f.status.length) p.set("status", f.status.join(","));
  if (typeof f.amountMin === "string") p.set("min", fromMinor(f.amountMin, baseDecimals));
  if (typeof f.amountMax === "string") p.set("max", fromMinor(f.amountMax, baseDecimals));
  if (typeof f.text === "string") p.set("q", f.text);
  const s = sort as { sortBy?: string; sortDir?: string } | null;
  if (s?.sortBy) p.set("sort", s.sortBy);
  if (s?.sortDir) p.set("dir", s.sortDir);
  return p.toString();
}

export function csv(v: string | null | undefined): string[] {
  return v ? v.split(",").filter(Boolean) : [];
}

/** Plain decimal input -> string usable by toMinor, or null when blank/invalid. */
export function cleanDecimal(v: string): string | null {
  const s = v.trim().replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}
