import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";
import { listProjects } from "@/server/services/projects";
import { decimalsOf } from "../budgets/dto";
import { progressTone } from "../budgets/progress-tone";
import { NewProjectDialog } from "./new-project-dialog";

export const metadata = { title: "Projects" };

export default async function ProjectsPage() {
  const ctx = await getContext();
  const [household, projects] = await Promise.all([getHousehold(ctx, {}), listProjects(ctx, {})]);
  const newButton = <NewProjectDialog baseCurrency={household.baseCurrency} />;

  return (
    <div className="space-y-6">
      <PageHeader title="Projects" description="Trips and one-off spending sprees, with a budget attached." actions={newButton} />
      {projects.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="sad-piggy" title="No projects yet. Suspiciously frugal." body="Create one, then tag transactions with it." action={newButton} />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {projects.map((p) => {
            const cur = p.budgetCurrency;
            return (
              <Link key={p.id} href={`/projects/${p.id}`} className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                <Card className="h-full transition-colors hover:bg-secondary">
                  <CardHeader className="gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="truncate text-base">{p.name}</CardTitle>
                      {p.excludeFromBudgets ? <Badge variant="secondary">Outside budgets</Badge> : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {p.startDate && p.endDate ? `${p.startDate} to ${p.endDate}` : (p.startDate ?? "No dates")}
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {p.budgetAmount && cur ? (
                      <>
                        <Progress value={p.pct} className={progressTone(p.pct)} aria-label="Project budget used" />
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="text-muted-foreground">Spent</span>
                          <span>
                            <Money minor={p.spent.toString()} currency={cur} decimals={decimalsOf(cur)} />
                            <span className="text-muted-foreground">
                              {" of "}
                              <Money minor={p.budgetAmount.toString()} currency={cur} decimals={decimalsOf(cur)} />
                            </span>
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="space-y-1 text-sm">
                        {p.totals.length === 0 ? <p className="text-muted-foreground">Nothing spent yet.</p> : null}
                        {p.totals.map((t) => (
                          <div key={t.currency} className="flex justify-between gap-2">
                            <span className="text-muted-foreground">Spent</span>
                            <Money minor={t.spent.toString()} currency={t.currency} decimals={decimalsOf(t.currency)} />
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
