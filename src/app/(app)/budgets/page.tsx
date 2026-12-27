import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { getContext } from "@/server/auth/session";
import { getBudgetStatus, listBudgets } from "@/server/services/budgets";
import { getHousehold } from "@/server/services/household";
import { METHOD_LABEL, PERIOD_LABEL, toStatusDTO, type StatusDTO } from "./dto";
import { NewBudgetDialog } from "./new-budget-dialog";
import { progressTone } from "./progress-tone";

export const metadata = { title: "Budgets" };

/** "of <this period's limit>", or how far over when carried deficits leave no limit at all. */
function Limit({ status }: { status: StatusDTO }) {
  const available = BigInt(status.overall.available);
  const limit = BigInt(status.overall.spent) + available;
  const broke = limit <= 0n && available < 0n;
  return (
    <span className={broke ? "text-destructive" : "text-muted-foreground"}>
      {broke ? " · over by " : " of "}
      <Money minor={(broke ? -available : limit).toString()} currency={status.currency} decimals={status.decimals} />
    </span>
  );
}

export default async function BudgetsPage() {
  const ctx = await getContext();
  const [household, budgets] = await Promise.all([getHousehold(ctx, {}), listBudgets(ctx, {})]);

  const statuses: { id: string; name: string; method: StatusDTO["method"]; periodType: string; status: StatusDTO | null }[] = [];
  for (const b of budgets) {
    let status: StatusDTO | null = null;
    try {
      status = toStatusDTO(await getBudgetStatus(ctx, { budgetId: b.id }));
    } catch {
      status = null;
    }
    statuses.push({ id: b.id, name: b.name, method: b.method, periodType: b.periodType, status });
  }

  const newButton = <NewBudgetDialog baseCurrency={household.baseCurrency} />;

  return (
    <div className="space-y-6">
      <PageHeader title="Budgets" description="Spending limits, for people who like limits." actions={newButton} />
      {statuses.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="sad-piggy" title="No budget. Bold strategy." body="Create one and the numbers will start judging you gently." action={newButton} />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {statuses.map((b) => (
            <Link key={b.id} href={`/budgets/${b.id}`} className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
              <Card className="h-full transition-colors hover:bg-secondary">
                <CardHeader className="gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="truncate text-base">{b.name}</CardTitle>
                    <Badge variant="secondary">{METHOD_LABEL[b.method]}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{PERIOD_LABEL[b.periodType as keyof typeof PERIOD_LABEL] ?? b.periodType}</p>
                </CardHeader>
                <CardContent className="space-y-2">
                  {b.status ? (
                    <>
                      {b.method === "tracking" ? null : <Progress value={b.status.overall.pct} className={progressTone(b.status.overall.pct)} aria-label="Budget progress" />}
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="text-muted-foreground">Spent</span>
                        <span>
                          <Money minor={b.status.overall.spent} currency={b.status.currency} decimals={b.status.decimals} />
                          {b.method === "tracking" ? null : <Limit status={b.status} />}
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">This period could not be calculated. Open the budget to see why.</p>
                  )}
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
