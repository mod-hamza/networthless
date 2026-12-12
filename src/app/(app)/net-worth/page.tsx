import { getContext } from "@/server/auth/session";
import { addDays } from "@/lib/engine";
import { todayInTz } from "@/lib/dates";
import { netWorth } from "@/server/services/accounts";
import { listAssetAccounts, listHoldings } from "@/server/services/holdings";
import { getHousehold } from "@/server/services/household";
import { history, rebuildSnapshots, snapshotNetWorth } from "@/server/services/networth";
import { NetWorthView, type HoldingDTO } from "./net-worth-view";

export const metadata = { title: "Net worth" };

const HISTORY_DAYS = 1825;

export default async function NetWorthPage() {
  const ctx = await getContext();
  const household = await getHousehold(ctx, {});
  const today = todayInTz(household.timezone);
  const from = addDays(today, -HISTORY_DAYS);

  let hist = await history(ctx, { from, to: today });
  // No job has run yet: take today's snapshot, and on the very first visit backfill a year. Viewers just skip it.
  if (hist.points[hist.points.length - 1]?.date !== today) {
    try {
      if (hist.points.length === 0) await rebuildSnapshots(ctx, { fromDate: addDays(today, -365) });
      else await snapshotNetWorth(ctx, {});
      hist = await history(ctx, { from, to: today });
    } catch {
      /* read-only role */
    }
  }

  const [nw, holdings, assets] = await Promise.all([netWorth(ctx, {}), listHoldings(ctx, { today }), listAssetAccounts(ctx, {})]);
  const holdingDTOs: HoldingDTO[] = holdings.map((h) => ({
    id: h.id,
    name: h.assetName,
    symbol: h.symbol,
    accountName: h.accountName,
    quantity: h.quantity,
    currency: h.currency,
    decimals: h.currencyDecimals,
    precision: h.precision,
    latestPrice: h.latestPrice,
    priceDate: h.priceDate,
    valueMinor: h.valueMinor?.toString() ?? null,
    stale: h.stale,
    daysSincePrice: h.daysSincePrice,
  }));

  return (
    <NetWorthView
      today={today}
      currency={household.baseCurrency}
      decimals={household.baseCurrencyDecimals}
      current={{ net: nw.netWorth, assets: nw.assets, liabilities: nw.liabilities, missingRates: nw.missingRates }}
      points={hist.points}
      holdings={holdingDTOs}
      assets={assets.map((a) => ({ ...a, valueMinor: a.valueMinor?.toString() ?? null }))}
    />
  );
}
