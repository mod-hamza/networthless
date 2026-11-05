import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Money } from "@/components/money";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const ctx = await getContext();
  const household = await getHousehold(ctx, {});

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Nothing to show yet. Honestly, that is the best your net worth has looked.</p>
      </div>
      <Card>
        <CardHeader>
          <CardDescription>Net worth</CardDescription>
          <CardTitle className="text-3xl">
            <Money minor={0} currency={household.baseCurrency} decimals={household.baseCurrencyDecimals} />
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Accounts and transactions arrive in the next phase. Until then, this is a very tidy empty room.
        </CardContent>
      </Card>
    </div>
  );
}
