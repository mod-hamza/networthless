import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { getContext } from "@/server/auth/session";
import { listAnomalies } from "@/server/services/anomalies";
import { AlertActions } from "./alert-actions";

export const metadata = { title: "Insights" };

const KIND_LABEL = {
  large_transaction: "Large transaction",
  category_pace: "Spending pace",
  new_payee_large: "New payee",
  subscription_price_change: "Price change",
  duplicate_charge: "Duplicate charge",
} as const;

export default async function InsightsPage() {
  const ctx = await getContext();
  const alerts = await listAnomalies(ctx, { status: "open", limit: 100 });
  return (
    <div className="space-y-4">
      <PageHeader
        title="Insights"
        description="Things that look off compared with your last six months. Mark one expected and similar ones stay quiet."
      />
      {alerts.length === 0 ? (
        <EmptyState anim="check-pop" title="Nothing weird. Yet." />
      ) : (
        <ul className="space-y-2">
          {alerts.map((a) => (
            <li key={a.id}>
              <Card className="flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{KIND_LABEL[a.kind]}</span>
                    {a.payeeName ? <span>{a.payeeName}</span> : null}
                    {a.categoryName ? <span>{a.categoryName}</span> : null}
                    <span>{a.createdAt.toISOString().slice(0, 10)}</span>
                  </div>
                  <p className="text-sm">{a.reason}</p>
                </div>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  {a.amount !== null && a.currency ? (
                    <Money minor={a.amount} currency={a.currency} decimals={a.decimals} className="text-sm font-medium" />
                  ) : null}
                  <AlertActions id={a.id} />
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
