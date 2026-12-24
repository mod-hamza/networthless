import { notFound } from "next/navigation";
import { addDays } from "@/lib/engine/cal";
import { getContext } from "@/server/auth/session";
import { AppError, NotFoundError } from "@/server/errors";
import { getBudgetStatus, listBudgetMoves } from "@/server/services/budgets";
import { listCategoryTree } from "@/server/services/categories";
import { toStatusDTO } from "../dto";
import { BudgetView, type CategoryOption } from "./budget-view";

export const metadata = { title: "Budget" };

export default async function BudgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ p?: string }>;
}) {
  const { id } = await params;
  const { p } = await searchParams;
  const ctx = await getContext();

  let status;
  try {
    const periodStart = p && /^\d{4}-\d{2}-\d{2}$/.test(p) ? p : undefined;
    status = toStatusDTO(await getBudgetStatus(ctx, { budgetId: id, periodStart }));
  } catch (e) {
    if (e instanceof NotFoundError || (e instanceof AppError && e.code === "VALIDATION" && !p)) notFound();
    if (e instanceof AppError) {
      return <p className="text-sm text-muted-foreground">{e.message}</p>;
    }
    throw e;
  }

  const moves = await listBudgetMoves(ctx, { budgetId: id, periodStart: status.period.start });
  const tree = await listCategoryTree(ctx, { type: "expense" });
  const options: CategoryOption[] = tree.flatMap((root) => [
    { id: root.id, name: root.name, depth: 0 },
    ...root.children.map((c) => ({ id: c.id, name: c.name, depth: 1 })),
  ]);

  const fixedRange = status.periodType === "custom_range";
  return (
    <BudgetView
      key={status.period.start}
      initialMoves={moves.map((m) => ({ id: m.id, from: m.from, to: m.to, amount: m.amount.toString(), reason: m.reason ?? "" }))}
      status={status}
      options={options}
      prev={fixedRange ? null : addDays(status.period.start, -1)}
      next={fixedRange ? null : addDays(status.period.end, 1)}
      canRecalculate={ctx.role === "owner" || ctx.role === "admin"}
    />
  );
}
