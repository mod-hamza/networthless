import { getContextOrNull } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { maxBytes } from "@/server/services/attachments";
import { MAX_RECEIPTS_PER_UPLOAD, uploadReceipts } from "@/server/services/receipts";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/** POST multipart: one or more `files` (JPEG, PNG, HEIC, PDF). Creates draft transactions; never confirms. */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Not signed in" }, { status: 401, headers: noStore });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes() * MAX_RECEIPTS_PER_UPLOAD + 256 * 1024) {
    return Response.json({ error: "Upload is too large" }, { status: 413, headers: noStore });
  }
  try {
    const form = await req.formData();
    const files = [...form.getAll("files"), ...form.getAll("file")].filter((f): f is File => f instanceof File);
    if (files.length === 0) return Response.json({ error: "No files" }, { status: 400, headers: noStore });
    const items = await uploadReceipts(
      ctx,
      await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) }))),
    );
    return Response.json({ items }, { status: 201, headers: noStore });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status, headers: noStore });
    throw e;
  }
}
