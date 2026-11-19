import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { exportFullJson } from "@/server/services/export";

export const dynamic = "force-dynamic";

/** GET /api/export/full: versioned household JSON (schemaVersion 1, see docs/EXPORT_SCHEMA.md). */
export async function GET() {
  // Outside the try: getContext() redirects when the caller is signed out.
  const ctx = await getContext();
  try {
    const data = await exportFullJson(ctx, {});
    const day = new Date().toISOString().slice(0, 10);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="networthless-export-v1-${day}.json"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
