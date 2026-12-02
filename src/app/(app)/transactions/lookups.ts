import { isoDecimals } from "@/app/(app)/accounts/shared";
import type { Lookups, TxRow } from "@/components/transactions/types";
import type { Context } from "@/server/context";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { getHousehold } from "@/server/services/household";
import { listPayees } from "@/server/services/payees";
import { listTags } from "@/server/services/tags";

/** Bigint/Date safe copy for the client boundary. */
export function plain<T>(v: unknown): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) as T;
}

type CatNode = { id: string; name: string; type: string; children: CatNode[] };

export async function getLookups(ctx: Context): Promise<Lookups> {
  const [hh, accounts, tree, tags, payees] = await Promise.all([
    getHousehold(ctx, {}),
    listAccounts(ctx, {}),
    listCategoryTree(ctx, {}),
    listTags(ctx, {}),
    listPayees(ctx, {}),
  ]);
  const categories: Lookups["categories"] = [];
  const walk = (nodes: CatNode[], prefix: string) => {
    for (const n of nodes) {
      categories.push({ id: n.id, label: prefix + n.name, type: n.type });
      walk(n.children, `${prefix}${n.name} / `);
    }
  };
  walk(tree as unknown as CatNode[], "");
  return {
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, decimals: isoDecimals(a.currency) })),
    categories,
    tags: tags.map((t) => ({ id: t.id, name: t.name })),
    payees: payees.map((p) => ({ id: p.id, name: p.name })),
    base: { currency: hh.baseCurrency, decimals: hh.baseCurrencyDecimals },
    tz: hh.timezone,
    firstDayOfWeek: hh.firstDayOfWeek,
  };
}

export function toRows(items: unknown[]): TxRow[] {
  return plain<TxRow[]>(items);
}
