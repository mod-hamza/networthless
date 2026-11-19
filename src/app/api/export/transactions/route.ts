import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { exportTransactionsCsv } from "@/server/services/export";

export const dynamic = "force-dynamic";

/** GET /api/export/transactions?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&accountIds=uuid,uuid */
export async function GET(req: Request) {
  // Outside the try: getContext() redirects when the caller is signed out.
  const ctx = await getContext();
  const params = new URL(req.url).searchParams;
  const accountIds = params.get("accountIds")?.split(",").filter(Boolean);
  try {
    const csv = await exportTransactionsCsv(ctx, {
      dateFrom: params.get("dateFrom") ?? undefined,
      dateTo: params.get("dateTo") ?? undefined,
      accountIds,
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="networthless-transactions-${day}.csv"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
