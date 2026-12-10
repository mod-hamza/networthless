import Link from "next/link";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export type UpcomingBillItem = {
  id: string;
  name: string;
  dueDate: string;
  daysUntilDue: number;
  /** Positive minor units as a string. */
  amount: string;
  currency: string;
  decimals: number;
  overdue: boolean;
};

function whenLabel(n: number): string {
  if (n < 0) return `${-n} ${-n === 1 ? "day" : "days"} overdue`;
  if (n === 0) return "Due today";
  if (n === 1) return "Tomorrow";
  return `In ${n} days`;
}

/** Next five bills. Server-safe: the caller passes already-loaded bills and the dashboard registers it. */
export function UpcomingBillsWidget({ bills }: { bills: UpcomingBillItem[] }) {
  const next = bills.slice(0, 5);

  return (
    <Card className="h-full gap-3 overflow-hidden">
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">Upcoming bills</CardTitle>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
        {next.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing due soon. Bold.</p>
        ) : (
          <ul className="divide-y">
            {next.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{b.name}</p>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>{whenLabel(b.daysUntilDue)}</span>
                    {b.overdue ? (
                      <Badge variant="destructive" className="motion-safe:animate-pulse">
                        Overdue
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <Money minor={b.amount} currency={b.currency} decimals={b.decimals} className="shrink-0 text-sm font-medium" />
              </li>
            ))}
          </ul>
        )}
        <Link href="/recurring?tab=bills" className="mt-auto text-xs text-primary underline-offset-4 hover:underline">
          All bills
        </Link>
      </CardContent>
    </Card>
  );
}
