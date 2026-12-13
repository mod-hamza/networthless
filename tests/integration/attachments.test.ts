import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { attachment } from "@/db/schema/ops";
import { eq } from "drizzle-orm";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import {
  deleteAttachment,
  listAttachments,
  readAttachment,
  signedUrl,
  uploadAttachment,
} from "@/server/services/attachments";
import { createTransaction } from "@/server/services/transactions";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nw-att-"));
  process.env.ATTACHMENTS_DIR = dir;
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ATTACHMENTS_DIR;
  delete process.env.ATTACHMENT_MAX_MB;
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("plaintext-marker-receipt-data".repeat(5))]);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
const tokenOf = (url: string) => new URL(url, "http://x").searchParams.get("t")!;

async function mkTx(ctx: Awaited<ReturnType<typeof makeUser>>["ctx"]) {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name: "A", type: "bank", currency: "USD" }).returning();
  return createTransaction(ctx, { accountId: a.id, date: "2026-01-05", amount: -1234, rawPayee: "Shop" });
}

describe("attachments", () => {
  it("stores encrypted bytes, lists with signed url and reads back", async () => {
    const { ctx } = await makeUser();
    const t = await mkTx(ctx);
    const v = await uploadAttachment(ctx, { transactionId: t.id, filename: "../../evil/receipt 1.png", bytes: PNG, declaredType: "image/png" });
    expect(v.filename).toBe("receipt 1.png");
    expect(v.mimeType).toBe("image/png");

    const file = path.join(dir, ctx.householdId, `${v.id}.bin`);
    expect(existsSync(file)).toBe(true);
    const onDisk = readFileSync(file);
    expect(onDisk.equals(PNG)).toBe(false);
    expect(onDisk.includes(Buffer.from("plaintext-marker"))).toBe(false);

    const list = await listAttachments(ctx, { transactionId: t.id });
    expect(list).toHaveLength(1);
    const got = await readAttachment(ctx, { id: v.id, token: tokenOf(list[0].url) });
    expect(got.bytes.equals(PNG)).toBe(true);
    expect(got.mimeType).toBe("image/png");
  });

  it("rejects spoofed types, unsupported types and oversize files", async () => {
    const { ctx } = await makeUser();
    const base = { filename: "x", declaredType: "" };
    // PNG bytes claiming to be a PDF
    await expect(uploadAttachment(ctx, { ...base, filename: "a.pdf", bytes: PNG, declaredType: "application/pdf" })).rejects.toBeInstanceOf(ValidationError);
    // executable claiming to be an image
    await expect(uploadAttachment(ctx, { ...base, filename: "a.png", bytes: Buffer.from("MZ\x90\x00\x03\x00"), declaredType: "image/png" })).rejects.toBeInstanceOf(ValidationError);
    // binary named .txt
    await expect(uploadAttachment(ctx, { ...base, filename: "a.txt", bytes: Buffer.from([1, 2, 0, 3]), declaredType: "text/plain" })).rejects.toBeInstanceOf(ValidationError);
    // svg and html are not allowed
    await expect(uploadAttachment(ctx, { ...base, filename: "a.svg", bytes: Buffer.from("<svg onload=alert(1)/>"), declaredType: "image/svg+xml" })).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadAttachment(ctx, { ...base, filename: "a.txt", bytes: Buffer.from("<html>"), declaredType: "text/html" })).rejects.toBeInstanceOf(ValidationError);
    // valid csv and pdf pass
    expect((await uploadAttachment(ctx, { ...base, filename: "r.csv", bytes: Buffer.from("a,b\n1,2\n"), declaredType: "text/csv" })).mimeType).toBe("text/csv");
    expect((await uploadAttachment(ctx, { ...base, filename: "r.pdf", bytes: PDF, declaredType: "application/pdf" })).mimeType).toBe("application/pdf");

    process.env.ATTACHMENT_MAX_MB = "0.001";
    await expect(uploadAttachment(ctx, { ...base, filename: "big.pdf", bytes: Buffer.concat([PDF, Buffer.alloc(5000)]), declaredType: "application/pdf" })).rejects.toBeInstanceOf(ValidationError);
    delete process.env.ATTACHMENT_MAX_MB;
  });

  it("rejects expired, tampered and mismatched signed urls", async () => {
    const { ctx } = await makeUser();
    const a = await uploadAttachment(ctx, { filename: "r.pdf", bytes: PDF, declaredType: "application/pdf" });
    const b = await uploadAttachment(ctx, { filename: "s.pdf", bytes: PDF, declaredType: "application/pdf" });
    const token = tokenOf(signedUrl(a.id));
    await expect(readAttachment(ctx, { id: a.id, token })).resolves.toBeTruthy();
    await expect(readAttachment(ctx, { id: a.id, token, now: Date.now() + 6 * 60_000 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(readAttachment(ctx, { id: a.id, token: token.slice(0, -2) + "xx" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(readAttachment(ctx, { id: b.id, token })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(readAttachment(ctx, { id: a.id, token: "" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is invisible to other households (tenant isolation)", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const t = await mkTx(A.ctx);
    const v = await uploadAttachment(A.ctx, { transactionId: t.id, filename: "r.png", bytes: PNG, declaredType: "image/png" });
    const token = tokenOf(v.url);
    await expect(readAttachment(B.ctx, { id: v.id, token })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteAttachment(B.ctx, { id: v.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(uploadAttachment(B.ctx, { transactionId: t.id, filename: "r.png", bytes: PNG, declaredType: "image/png" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listAttachments(B.ctx, { transactionId: t.id })).toHaveLength(0);
    expect(await listAttachments(A.ctx, { transactionId: t.id })).toHaveLength(1);
  });

  it("soft delete hides the attachment but keeps the file", async () => {
    const { ctx } = await makeUser();
    const v = await uploadAttachment(ctx, { filename: "r.pdf", bytes: PDF, declaredType: "application/pdf" });
    await deleteAttachment(ctx, { id: v.id });
    await expect(readAttachment(ctx, { id: v.id, token: tokenOf(v.url) })).rejects.toBeInstanceOf(NotFoundError);
    expect(existsSync(path.join(dir, ctx.householdId, `${v.id}.bin`))).toBe(true);
    const [row] = await db.select().from(attachment).where(eq(attachment.id, v.id));
    expect(row.deletedAt).not.toBeNull();
  });
});
