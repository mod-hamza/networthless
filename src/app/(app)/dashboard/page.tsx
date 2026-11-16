import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const ctx = await getContext();
  const household = await getHousehold(ctx, {});

  return (
    <div className="space-y-6">
      <PageHeader title="Dashboard" description="Your finances at a glance. There is not much to glance at." />
      <Card>
        <CardHeader>
          <CardDescription>Net worth</CardDescription>
          <CardTitle className="text-3xl">
            <Money minor={0} currency={household.baseCurrency} decimals={household.baseCurrencyDecimals} />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyState
            anim="empty-wallet"
            title="Nothing here yet"
            body="The wallet is empty and the moth has left. Accounts and transactions arrive in the next phase. Until then, this is a very tidy empty room."
          />
        </CardContent>
      </Card>
    </div>
  );
}
