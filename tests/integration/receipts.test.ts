import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { account } from "@/db/schema/accounts";
import { category } from "@/db/schema/categorization";
import { notification } from "@/db/schema/notifications";
import { attachment } from "@/db/schema/ops";
import { transaction } from "@/db/schema/transactions";
import type { OCRProvider, OcrResult } from "@/server/ai/ocr";
import type { Context } from "@/server/context";
import { ConflictError, NotFoundError } from "@/server/errors";
import { listDuplicates } from "@/server/services/duplicates";
import { addPayeeAlias, createPayee } from "@/server/services/payees";
import {
  confirmReceipt,
  confirmReceipts,
  listReviewItems,
  processReceipt,
  setReceiptOcrProvider,
  uploadReceipts,
} from "@/server/services/receipts";
import { createTransaction } from "@/server/services/transactions";
import { db, makeUser } from "./helpers";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nw-receipts-"));
  process.env.ATTACHMENTS_DIR = dir;
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ATTACHMENTS_DIR;
});
afterEach(() => setReceiptOcrProvider(null));

const today = () => new Date().toISOString().slice(0, 10);

let seq = 0;
/** Minimal valid JPEG header plus unique padding so every upload is a distinct file. */
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`receipt-${++seq}-${Math.random()}`)]);
const heic = () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.from(`-${++seq}`)]);

function mock(result: Partial<OcrResult> | Error): OCRProvider {
  return {
    name: "llm-vision",
    async extract() {
      if (result instanceof Error) throw result;
      return { merchant: "Corner Cafe", date: today(), total: "12.30", currency: "USD", confidence: 0.95, ...result };
    },
  };
}

async function fixture() {
  const { ctx } = await makeUser();
  const [a] = await db
    .insert(account)
    .values({ householdId: ctx.householdId, name: "Main", type: "bank", currency: "USD" })
    .returning();
  return { ctx, accountId: a!.id };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

async function cat(ctx: Context, name: string) {
  const [c] = await db.insert(category).values({ householdId: ctx.householdId, name }).returning();
  return c!.id;
}

async function scan(fx: Fx, o: Parameters<typeof mock>[0] = {}) {
  setReceiptOcrProvider(mock(o));
  const [r] = await uploadReceipts(fx.ctx, [{ name: "r.jpg", bytes: jpeg(), type: "image/jpeg" }]);
  expect(r!.error).toBeNull();
  const [att] = await db.select().from(attachment).where(eq(attachment.id, r!.attachmentId!));
  const [t] = await db.select().from(transaction).where(eq(transaction.id, att!.transactionId!));
  return { att: att!, t: t! };
}

describe("receipt pipeline", () => {
  it("creates a draft, links the attachment, and never confirms", async () => {
    const fx = await fixture();
    const { att, t } = await scan(fx);
    expect(t.status).toBe("draft");
    expect(t.amount).toBe(-1230n);
    expect(t.attachmentId).toBe(att.id);
    expect(t.accountId).toBe(fx.accountId);
    const cf = t.customFields as { ocrConfidence: Record<string, number> };
    expect(cf.ocrConfidence.amount).toBe(0.95);
    expect(cf.ocrConfidence.category).toBe(0);

    const { items } = await listReviewItems(fx.ctx, {});
    expect(items).toHaveLength(1);
    expect(items[0]!.attachment?.url).toContain(`/api/attachments/${att.id}`);

    const notes = await db
      .select()
      .from(notification)
      .where(and(eq(notification.householdId, fx.ctx.householdId), eq(notification.event, "receipt_review")));
    expect(notes).toHaveLength(1);

    // Only a person can move it out of draft.
    await expect(confirmReceipt({ ...fx.ctx, actor: "system" }, { id: t.id })).rejects.toThrow();
    const [still] = await db.select().from(transaction).where(eq(transaction.id, t.id));
    expect(still!.status).toBe("draft");
  });

  it("resolves the merchant through a payee alias", async () => {
    const fx = await fixture();
    const p = await createPayee(fx.ctx, { name: "Starbucks" });
    await addPayeeAlias(fx.ctx, { payeeId: p.id, alias: "STARBUCKS #1234 DXB" });
    const { t } = await scan(fx, { merchant: "Starbucks #1234 DXB" });
    expect(t.payeeId).toBe(p.id);
    expect(t.rawPayee).toBe("Starbucks #1234 DXB");
  });

  it("records the categorization source", async () => {
    const fx = await fixture();
    const food = await cat(fx.ctx, "Food");
    const p = await createPayee(fx.ctx, { name: "Corner Cafe", defaultCategoryId: food });
    const { t } = await scan(fx);
    expect(t.payeeId).toBe(p.id);
    expect(t.categorizationSource).toBe("payee_default");
    expect(t.categorizationConfidence).toBeGreaterThan(0);
    const { items } = await listReviewItems(fx.ctx, {});
    expect(items[0]!.categoryId).toBe(food);
    expect(items[0]!.categorizationSource).toBe("payee_default");
  });

  it("flags a duplicate of an existing transaction", async () => {
    const fx = await fixture();
    await createTransaction(fx.ctx, {
      accountId: fx.accountId,
      date: today(),
      amount: -1230n,
      payeeName: "Corner Cafe",
      status: "cleared",
    });
    const { t } = await scan(fx);
    const dupes = await listDuplicates(fx.ctx, { transactionId: t.id });
    expect(dupes.length).toBeGreaterThan(0);
  });

  it("turns an OCR failure into an empty draft with an error note", async () => {
    const fx = await fixture();
    const { t } = await scan(fx, new Error("model offline"));
    expect(t.status).toBe("draft");
    expect(t.amount).toBe(0n);
    expect(t.notes).toContain("model offline");
    const { items } = await listReviewItems(fx.ctx, {});
    expect(items[0]!.ocr?.error).toContain("Could not read");
    expect(items[0]!.confidence?.amount).toBe(0);
    await expect(confirmReceipt(fx.ctx, { id: t.id })).rejects.toThrow(/amount/i);
  });

  it("stores HEIC but needs a vision model when only Tesseract is available", async () => {
    const fx = await fixture();
    const [r] = await uploadReceipts(fx.ctx, [{ name: "r.heic", bytes: heic(), type: "image/heic" }]);
    const [att] = await db.select().from(attachment).where(eq(attachment.id, r!.attachmentId!));
    expect(att!.mimeType).toBe("image/heic");
    const [t] = await db.select().from(transaction).where(eq(transaction.id, att!.transactionId!));
    expect(t!.status).toBe("draft");
    expect(t!.notes).toContain("vision model");
  });

  it("rejects unsupported files without stopping the rest", async () => {
    const fx = await fixture();
    setReceiptOcrProvider(mock({}));
    const res = await uploadReceipts(fx.ctx, [
      { name: "notes.txt", bytes: Buffer.from("hello"), type: "text/plain" },
      { name: "ok.jpg", bytes: jpeg(), type: "image/jpeg" },
    ]);
    expect(res[0]!.error).toMatch(/JPEG, PNG, HEIC or PDF/);
    expect(res[1]!.error).toBeNull();
  });

  it("reports ok:false and makes no draft when there is no bank or cash account", async () => {
    const { ctx } = await makeUser();
    setReceiptOcrProvider(mock({}));
    const [r] = await uploadReceipts(ctx, [{ name: "r.jpg", bytes: jpeg(), type: "image/jpeg" }]);
    const res = await processReceipt(ctx, r!.attachmentId!);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/account/i);
  });
});

describe("confirming", () => {
  it("applies edits, clears the draft, and learns the manual category", async () => {
    const fx = await fixture();
    const food = await cat(fx.ctx, "Food");
    const { t } = await scan(fx);
    await confirmReceipt(fx.ctx, {
      id: t.id,
      status: "pending",
      edits: { amount: "15.00", categoryId: food, payeeName: "The Corner Cafe", date: today() },
    });
    const [row] = await db.select().from(transaction).where(eq(transaction.id, t.id));
    expect(row!.status).toBe("pending");
    expect(row!.amount).toBe(-1500n);
    expect(row!.categorizationSource).toBe("manual");
    await expect(confirmReceipt(fx.ctx, { id: t.id })).rejects.toBeInstanceOf(ConflictError);
  });

  it("batch confirm skips low-confidence drafts", async () => {
    const fx = await fixture();
    const food = await cat(fx.ctx, "Food");
    await createPayee(fx.ctx, { name: "Corner Cafe", defaultCategoryId: food });
    const good = await scan(fx, { confidence: 0.97 });
    const weak = await scan(fx, { confidence: 0.6, merchant: "Other Place", total: "9.99" });
    const r = await confirmReceipts(fx.ctx, { ids: [good.t.id, weak.t.id] });
    expect(r.confirmed).toEqual([good.t.id]);
    expect(r.skipped.map((s) => s.id)).toEqual([weak.t.id]);
    const [w] = await db.select().from(transaction).where(eq(transaction.id, weak.t.id));
    expect(w!.status).toBe("draft");
  });
});

describe("tenant isolation", () => {
  it("keeps receipts private to their household", async () => {
    const a = await fixture();
    const b = await fixture();
    const { att, t } = await scan(a);
    expect((await listReviewItems(b.ctx, {})).items).toHaveLength(0);
    await expect(confirmReceipt(b.ctx, { id: t.id })).rejects.toBeInstanceOf(NotFoundError);
    const res = await processReceipt(b.ctx, att.id);
    expect(res.ok).toBe(false);
    expect((await listReviewItems(a.ctx, {})).items).toHaveLength(1);
  });
});
