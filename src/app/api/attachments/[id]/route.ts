import { getContextOrNull } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { contentDisposition, deleteAttachment, readAttachment } from "@/server/services/attachments";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

function fail(e: unknown) {
  if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status, headers: noStore });
  throw e;
}

/** GET /api/attachments/<id>?t=<signed token>[&download=1]. Needs the signature AND a session of the owning household. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Not signed in" }, { status: 401, headers: noStore });
  const { id } = await params;
  const url = new URL(req.url);
  try {
    const f = await readAttachment(ctx, { id, token: url.searchParams.get("t") ?? "" });
    const inline = f.mimeType.startsWith("image/") && url.searchParams.get("download") !== "1";
    return new Response(new Uint8Array(f.bytes), {
      headers: {
        "content-type": f.mimeType,
        "content-length": String(f.bytes.length),
        "content-disposition": contentDisposition(inline ? "inline" : "attachment", f.filename),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Not signed in" }, { status: 401, headers: noStore });
  try {
    const { id } = await params;
    return Response.json(await deleteAttachment(ctx, { id }), { headers: noStore });
  } catch (e) {
    return fail(e);
  }
}
