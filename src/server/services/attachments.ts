import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { attachment } from "@/db/schema/ops";
import { transaction } from "@/db/schema/transactions";
import { decrypt, encrypt, signPayload, verifyPayload } from "@/lib/crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";

/** PRD 6.12 / 10.4 / 10.5. Files are AES-256-GCM encrypted on disk, metadata lives in Postgres. */

export const ATTACHMENT_URL_TTL_MS = 5 * 60_000;
const PURPOSE = "attachment";

export function maxBytes(): number {
  const mb = Number(process.env.ATTACHMENT_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 10) * 1024 * 1024;
}

export function attachmentsDir(): string {
  return path.resolve(process.env.ATTACHMENTS_DIR || "./data/attachments");
}

/* ------------------------------ type sniffing ------------------------------- */

export const ALLOWED_MIME = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/pdf",
  "text/plain",
  "text/csv",
] as const;
export type AllowedMime = (typeof ALLOWED_MIME)[number];

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

/** Detects the type from content only. Returns null for anything outside the allow-list. */
export function sniffType(bytes: Buffer, filename: string): AllowedMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp" && HEIC_BRANDS.has(bytes.toString("latin1", 8, 12))) {
    return "image/heic";
  }
  if (bytes.length >= 5 && bytes.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";

  // Text: no NUL bytes and valid UTF-8, and the extension must say txt or csv.
  const ext = path.extname(filename).toLowerCase();
  if ((ext === ".txt" || ext === ".csv") && bytes.length > 0 && !bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return ext === ".csv" ? "text/csv" : "text/plain";
    } catch {
      return null;
    }
  }
  return null;
}

const DECLARED_ALIASES: Record<string, AllowedMime[]> = {
  "image/jpg": ["image/jpeg"],
  "image/pjpeg": ["image/jpeg"],
  "image/heif": ["image/heic"],
  "application/csv": ["text/csv"],
  "application/x-pdf": ["application/pdf"],
};

function declaredMatches(declared: string, sniffed: AllowedMime): boolean {
  const d = declared.split(";")[0]!.trim().toLowerCase();
  if (d === "" || d === "application/octet-stream") return true;
  if (d === sniffed) return true;
  if (DECLARED_ALIASES[d]?.includes(sniffed)) return true;
  // A csv saved as text/plain (or the reverse) is harmless; both are inert text.
  return (d === "text/plain" || d === "text/csv") && (sniffed === "text/plain" || sniffed === "text/csv");
}

/** No path parts, no control or shell-ish characters, bounded length. */
export function safeFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  let name = base.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[^\p{L}\p{N} ._()\-]/gu, "_");
  name = name.replace(/\s+/g, " ").replace(/^[. ]+/, "").trim();
  if (name.length > 120) {
    const ext = path.extname(name).slice(0, 12);
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name || "attachment";
}

/* --------------------------------- views ---------------------------------- */

export type AttachmentView = {
  id: string;
  transactionId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  url: string;
};

const toView = (r: typeof attachment.$inferSelect): AttachmentView => ({
  id: r.id,
  transactionId: r.transactionId,
  filename: r.filename,
  mimeType: r.mimeType,
  sizeBytes: r.sizeBytes,
  createdAt: r.createdAt,
  url: signedUrl(r.id),
});

/** Short-lived download URL. The route also requires a session of the owning household. */
export function signedUrl(id: string, now = Date.now()): string {
  return `/api/attachments/${id}?t=${signPayload(PURPOSE, { id }, ATTACHMENT_URL_TTL_MS, now)}`;
}

const storageKeyFor = (householdId: string, id: string) => `${householdId}/${id}.bin`;

function filePath(key: string): string {
  const root = attachmentsDir();
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage key");
  return full;
}

/* -------------------------------- services -------------------------------- */

export const uploadAttachment = defineService({
  name: "attachment.upload",
  action: "attachment.create",
  write: true,
  input: z.object({
    transactionId: z.uuid().optional(),
    filename: z.string().min(1).max(500),
    bytes: z.instanceof(Buffer),
    declaredType: z.string().max(200).default(""),
  }),
  async handler(ctx, input, tx, { record }) {
    if (input.bytes.length === 0) throw new ValidationError("File is empty");
    if (input.bytes.length > maxBytes()) {
      throw new ValidationError(`File is larger than ${Math.round(maxBytes() / 1024 / 1024)} MB`);
    }
    const filename = safeFilename(input.filename);
    const mime = sniffType(input.bytes, filename);
    if (!mime) throw new ValidationError("Unsupported file type. Allowed: JPEG, PNG, WebP, HEIC, PDF, TXT, CSV");
    if (!declaredMatches(input.declaredType, mime)) {
      throw new ValidationError("File content does not match its declared type");
    }
    if (input.transactionId) {
      const [t] = await tx
        .select({ id: transaction.id })
        .from(transaction)
        .where(
          and(
            eq(transaction.id, input.transactionId),
            eq(transaction.householdId, ctx.householdId),
            isNull(transaction.deletedAt),
          ),
        );
      if (!t) throw new NotFoundError("Transaction not found");
    }

    const id = randomUUID();
    const key = storageKeyFor(ctx.householdId, id);
    const [row] = await tx
      .insert(attachment)
      .values({
        id,
        householdId: ctx.householdId,
        transactionId: input.transactionId ?? null,
        filename,
        mimeType: mime,
        sizeBytes: input.bytes.length,
        sha256: createHash("sha256").update(input.bytes).digest("hex"),
        storageKey: key,
        createdByUserId: ctx.userId,
      })
      .returning();

    const full = filePath(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, encrypt(input.bytes, id), { mode: 0o600 });
    await record("attachment", id, "create", null, row);
    return toView(row);
  },
});

export const listAttachments = defineService({
  name: "attachment.list",
  action: "attachment.read",
  write: false,
  input: z.object({ transactionId: z.uuid() }),
  async handler(ctx, input, tx) {
    const rows = await tx
      .select()
      .from(attachment)
      .where(
        and(
          eq(attachment.householdId, ctx.householdId),
          eq(attachment.transactionId, input.transactionId),
          isNull(attachment.deletedAt),
        ),
      )
      .orderBy(asc(attachment.createdAt));
    return rows.map(toView);
  },
});

/** Soft delete. The encrypted file stays on disk until the purge. */
export const deleteAttachment = defineService({
  name: "attachment.delete",
  action: "attachment.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(attachment)
      .where(and(eq(attachment.id, input.id), eq(attachment.householdId, ctx.householdId), isNull(attachment.deletedAt)));
    if (!before) throw new NotFoundError("Attachment not found");
    const [after] = await tx
      .update(attachment)
      .set({ deletedAt: new Date() })
      .where(and(eq(attachment.id, input.id), eq(attachment.householdId, ctx.householdId)))
      .returning();
    await record("attachment", input.id, "delete", before, after);
    return { id: input.id };
  },
});

/**
 * Download path used by the route. Requires a valid unexpired signature for this id AND an attachment in the
 * caller's household. Bad or expired signature = ForbiddenError; foreign or missing attachment = NotFoundError.
 */
export const readAttachment = defineService({
  name: "attachment.read",
  action: "attachment.read",
  write: false,
  input: z.object({ id: z.uuid(), token: z.string().max(2000), now: z.number().optional() }),
  async handler(ctx, input, tx) {
    const payload = verifyPayload<{ id?: string }>(PURPOSE, input.token, input.now);
    if (!payload || payload.id !== input.id) throw new ForbiddenError("Link expired or invalid");
    const [row] = await tx
      .select()
      .from(attachment)
      .where(and(eq(attachment.id, input.id), eq(attachment.householdId, ctx.householdId), isNull(attachment.deletedAt)));
    if (!row) throw new NotFoundError("Attachment not found");
    let bytes: Buffer;
    try {
      bytes = decrypt(await readFile(filePath(row.storageKey)), row.id);
    } catch {
      throw new NotFoundError("Attachment file is unavailable");
    }
    return { bytes, mimeType: row.mimeType, filename: row.filename };
  },
});

/** Remove the encrypted files of attachments soft-deleted before `cutoff`. Used by purge jobs. */
export async function removeAttachmentFile(householdId: string, id: string): Promise<void> {
  await rm(filePath(storageKeyFor(householdId, id)), { force: true });
}

/** Content-Disposition value with a safe ASCII fallback plus RFC 5987 filename*. */
export function contentDisposition(kind: "inline" | "attachment", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
