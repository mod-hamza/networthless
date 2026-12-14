import { currentToken, getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { PdfRenderError, PdfUnavailableError, renderPdf } from "@/server/pdf";
import { getReportDefinition } from "@/server/services/report-definitions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/reports/:id/pdf[?mask=1]: the saved report rendered to PDF. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // Outside the try: getContext() redirects when the caller is signed out.
  const ctx = await getContext();
  const { id } = await params;
  const mask = new URL(req.url).searchParams.get("mask") === "1";
  try {
    const report = await getReportDefinition(ctx, { id }); // 404 for other households
    const pdf = await renderPdf({ path: `/print/report/${report.id}`, sessionToken: (await currentToken()) ?? "", maskAmounts: mask });
    const slug = report.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "report";
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${slug}.pdf"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof PdfUnavailableError) return new Response(e.message, { status: 501, headers: { "content-type": "text/plain" } });
    if (e instanceof PdfRenderError) return new Response(e.message, { status: e.status, headers: { "content-type": "text/plain" } });
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
