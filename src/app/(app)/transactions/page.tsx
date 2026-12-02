import { TransactionsView } from "@/components/transactions/transactions-view";
import type { SavedViewDTO } from "@/components/transactions/types";
import { viewToQuery } from "@/components/transactions/url";
import { getContext } from "@/server/auth/session";
import { listSavedViews } from "@/server/services/saved-views";
import { listTransactions } from "@/server/services/transactions";
import { getLookups, toRows } from "./lookups";
import { parseListParams, type RawParams } from "./params";

export const metadata = { title: "Transactions" };

const PAGE_SIZE = 50;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const ctx = await getContext();
  const raw = await searchParams;
  const lookups = await getLookups(ctx);
  const { filter, sortBy, sortDir, page } = parseListParams(raw, lookups.base.decimals);
  const [result, views] = await Promise.all([
    listTransactions(ctx, { ...filter, sortBy, sortDir, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
    listSavedViews(ctx, { scope: "transactions" }),
  ]);
  const savedViews: SavedViewDTO[] = views.map((v) => ({
    id: v.id,
    name: v.name,
    query: viewToQuery(v.filter, v.sort, lookups.base.decimals),
  }));
  return (
    <TransactionsView
      rows={toRows(result.items)}
      total={result.total}
      page={page}
      pageSize={PAGE_SIZE}
      sortBy={sortBy}
      sortDir={sortDir}
      lookups={lookups}
      savedViews={savedViews}
    />
  );
}
