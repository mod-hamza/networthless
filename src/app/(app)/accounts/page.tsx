import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StaggerList } from "@/components/motion";
import { StatCard } from "@/components/stat-card";
import type { AccountType } from "@/db/schema/accounts";
import { getContext } from "@/server/auth/session";
import { getAccountBalances, listAccounts, netWorth } from "@/server/services/accounts";
import { getHousehold } from "@/server/services/household";
import { AccountDialog } from "./account-dialog";
import { Amounts, type Base, UtilizationBar } from "./account-parts";
import { ACCOUNT_GROUPS, TYPE_LABELS, isoDecimals, utilization } from "./shared";

export const metadata = { title: "Accounts" };

type Row = {
  id: string;
  name: string;
  type: AccountType;
  institution: string | null;
  color: string | null;
  archived: boolean;
  currency: string;
  decimals: number;
  cleared: string;
  available: string;
  clearedBase: string | null;
  availableBase: string | null;
  creditLimit: string | null;
  utilization: number | null;
};

function AccountCard({ r, base }: { r: Row; base: Base }) {
  return (
    <Link href={`/accounts/${r.id}`} className="block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className="h-full transition-colors hover:bg-muted/40">
        <CardHeader>
          <CardDescription className="flex items-center gap-2">
            <span
              aria-hidden
              className="inline-block size-2.5 shrink-0 rounded-full bg-muted-foreground"
              style={r.color ? { backgroundColor: r.color } : undefined}
            />
            <span className="truncate">{r.institution ?? TYPE_LABELS[r.type]}</span>
          </CardDescription>
          <CardTitle className="truncate">{r.name}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Amounts label="Cleared" minor={r.cleared} currency={r.currency} decimals={r.decimals} baseMinor={r.clearedBase} base={base} />
            <Amounts label="Available" minor={r.available} currency={r.currency} decimals={r.decimals} baseMinor={r.availableBase} base={base} />
          </div>
          {r.utilization !== null && r.creditLimit !== null ? (
            <UtilizationBar pct={r.utilization} limit={r.creditLimit} currency={r.currency} decimals={r.decimals} />
          ) : null}
        </CardContent>
      </Card>
    </Link>
  );
}

export default async function AccountsPage() {
  const ctx = await getContext();
  const [household, balances, list, nw] = await Promise.all([
    getHousehold(ctx, {}),
    getAccountBalances(ctx, { includeArchived: true }),
    listAccounts(ctx, { includeArchived: true }),
    netWorth(ctx, {}),
  ]);
  const base: Base = { code: household.baseCurrency, decimals: household.baseCurrencyDecimals };

  const meta = new Map(list.map((a) => [a.id, a]));
  const rows: Row[] = balances.accounts.map((b) => {
    const limit = meta.get(b.id)?.creditLimit ?? null;
    return {
      id: b.id,
      name: b.name,
      type: b.type,
      institution: meta.get(b.id)?.institution ?? null,
      color: meta.get(b.id)?.color ?? null,
      archived: b.archived,
      currency: b.currency,
      decimals: isoDecimals(b.currency),
      cleared: b.clearedMinor,
      available: b.availableMinor,
      clearedBase: b.baseClearedMinor,
      availableBase: b.baseAvailableMinor,
      creditLimit: limit === null ? null : limit.toString(),
      utilization: utilization(b.availableMinor, limit),
    };
  });
  const active = rows.filter((r) => !r.archived);
  const archived = rows.filter((r) => r.archived);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounts"
        description="Where the money sits, and where it went."
        actions={<AccountDialog baseCurrency={base.code} />}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Net worth">
          <Money minor={nw.netWorth} currency={base.code} decimals={base.decimals} />
        </StatCard>
        <StatCard label="Assets">
          <Money minor={nw.assets} currency={base.code} decimals={base.decimals} />
        </StatCard>
        <StatCard label="Liabilities">
          <Money minor={nw.liabilities} currency={base.code} decimals={base.decimals} />
        </StatCard>
      </div>
      {nw.missingRates.length ? (
        <p className="text-sm text-muted-foreground">
          No FX rate for {nw.missingRates.join(", ")}. Those accounts are left out of the totals.
        </p>
      ) : null}

      {active.length === 0 ? (
        <EmptyState
          anim="empty-wallet"
          title="No accounts. Very zen."
          body="Add one and the numbers start to mean something."
          action={<AccountDialog baseCurrency={base.code} />}
        />
      ) : (
        ACCOUNT_GROUPS.map((g) => {
          const items = active.filter((r) => g.types.includes(r.type));
          if (items.length === 0) return null;
          return (
            <section key={g.label} className="space-y-3">
              <h2 className="text-sm font-medium text-muted-foreground">{g.label}</h2>
              <StaggerList className="grid gap-3 md:grid-cols-2">
                {items.map((r) => (
                  <AccountCard key={r.id} r={r} base={base} />
                ))}
              </StaggerList>
            </section>
          );
        })
      )}

      {archived.length > 0 ? (
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">Archived ({archived.length})</summary>
          <div className="mt-3">
            <StaggerList className="grid gap-3 md:grid-cols-2">
              {archived.map((r) => (
                <AccountCard key={r.id} r={r} base={base} />
              ))}
            </StaggerList>
          </div>
        </details>
      ) : null}
    </div>
  );
}
