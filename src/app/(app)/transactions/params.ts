import { toMinor } from "@/lib/money";
import { transactionFilterSchema } from "@/server/services/transactions";
import { cleanDecimal, csv } from "@/components/transactions/url";

export type RawParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** URL search params -> validated list filter, sort and page. Invalid filters fall back to defaults. */
export function parseListParams(raw: RawParams, baseDecimals: number) {
  const candidate: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== undefined && !(Array.isArray(v) && v.length === 0)) candidate[k] = v;
  };
  const pick = (...keys: string[]) => keys.map((k) => one(raw[k])).find((v) => v !== undefined && v !== "");
  // Canonical names first; the dateFrom/categoryIds style is accepted too so every drill-down link works.
  set("dateFrom", pick("from", "dateFrom"));
  set("dateTo", pick("to", "dateTo"));
  set("accountIds", csv(pick("accounts", "accountIds")));
  set("categoryIds", csv(pick("categories", "categoryIds")));
  set("payeeIds", csv(pick("payees", "payeeIds")));
  set("tagIds", csv(pick("tags", "tagIds")));
  set("projectId", pick("projectId", "project"));
  const status = csv(one(raw.status)).filter((s) => s === "pending" || s === "cleared");
  set("status", status);
  for (const [param, field] of [["min", "amountMin"], ["max", "amountMax"]] as const) {
    const d = cleanDecimal(one(raw[param]) ?? "");
    if (d !== null) set(field, toMinor(d.replace("-", ""), baseDecimals).toString());
  }
  set("text", one(raw.q)?.trim() || undefined);
  const parsed = transactionFilterSchema.safeParse(candidate);
  const filter = parsed.success ? parsed.data : transactionFilterSchema.parse({});
  const sortBy = one(raw.sort) === "amount" ? ("amount" as const) : ("date" as const);
  const sortDir = one(raw.dir) === "asc" ? ("asc" as const) : ("desc" as const);
  const page = Math.max(1, Number.parseInt(one(raw.page) ?? "1", 10) || 1);
  return { filter, sortBy, sortDir, page };
}
