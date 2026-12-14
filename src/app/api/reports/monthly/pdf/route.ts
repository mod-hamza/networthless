import { currentToken, getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { PdfRenderError, PdfUnavailableError, renderPdf } from "@/server/pdf";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/reports/monthly/pdf?month=YYYY-MM[&mask=1]: the monthly summary as PDF. Defaults to last month. */
export async function GET(req: Request) {
  // Outside the try: getContext() redirects when the caller is signed out.
  await getContext();
  const sp = new URL(req.url).searchParams;
  const month = sp.get("month");
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return Response.json({ error: "Use month=YYYY-MM" }, { status: 400 });
  try {
    const pdf = await renderPdf({
      path: month ? `/print/monthly?month=${month}` : "/print/monthly",
      sessionToken: (await currentToken()) ?? "",
      maskAmounts: sp.get("mask") === "1",
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="monthly-summary${month ? `-${month}` : ""}.pdf"`,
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
