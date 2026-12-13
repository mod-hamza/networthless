import { getContextOrNull } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { listAttachments, maxBytes, uploadAttachment } from "@/server/services/attachments";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

function fail(e: unknown) {
  if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status, headers: noStore });
  throw e;
}

/** GET /api/attachments?transactionId=uuid -> attachments with 5 minute signed URLs. */
export async function GET(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Not signed in" }, { status: 401, headers: noStore });
  try {
    const transactionId = new URL(req.url).searchParams.get("transactionId") ?? "";
    const items = await listAttachments(ctx, { transactionId });
    return Response.json({ items }, { headers: noStore });
  } catch (e) {
    return fail(e);
  }
}

/** POST multipart: `file` (required), `transactionId` (optional). */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Not signed in" }, { status: 401, headers: noStore });
  const declared = Number(req.headers.get("content-length") ?? 0);
  // Multipart overhead is small; reject obviously oversized bodies before buffering them.
  if (declared > maxBytes() + 64 * 1024) {
    return Response.json({ error: "File is too large" }, { status: 413, headers: noStore });
  }
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400, headers: noStore });
    const tid = form.get("transactionId");
    const item = await uploadAttachment(ctx, {
      transactionId: typeof tid === "string" && tid ? tid : undefined,
      filename: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
      declaredType: file.type,
    });
    return Response.json({ item }, { status: 201, headers: noStore });
  } catch (e) {
    return fail(e);
  }
}
