import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { account } from "@/db/schema/accounts";
import { category, payee } from "@/db/schema/categorization";
import { currency as currencyTable } from "@/db/schema/money";
import { household } from "@/db/schema/identity";
import { attachment, jobLog } from "@/db/schema/ops";
import { transaction, transactionSplit } from "@/db/schema/transactions";
import { todayInTz } from "@/lib/dates";
import { toMinor } from "@/lib/money";
import { getOcrProvider, type OCRProvider, type OcrResult } from "@/server/ai/ocr";
import type { Context } from "../context";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../errors";
import { systemCtx } from "../jobs/system";
import { defineService } from "../service";
import { readAttachment, sniffType, signedUrl, uploadAttachment } from "./attachments";
import { categorize, recordCorrectionTx, type CategorizeSource } from "./categorize";
import { checkDuplicates } from "./duplicates";
import { emit } from "./notifications";
import { resolvePayee } from "./payees";
import { confirmDraft, createTransaction, updateTransaction } from "./transactions";

/**
 * PRD 6.11. Upload -> encrypted attachment -> queued job -> OCR -> payee -> categorize -> DRAFT transaction.
 * Nothing here ever confirms a transaction. Only confirmReceipt (a human action) does.
 */

export const RECEIPT_JOB = "receipts.process";
/** A field at or above this is "trusted" (no highlight, eligible for batch confirm). */
export const CONFIDENCE_OK = 0.9;
export const BATCH_FIELDS = ["merchant", "date", "amount", "currency", "category"] as const;
export const MAX_RECEIPTS_PER_UPLOAD = 20;
const RECEIPT_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"]);

/* ------------------------------ test seam ------------------------------ */

let ocrOverride: OCRProvider | null = null;
/** Tests: use this provider instead of the household's configured one. Pass null to reset. */
export function setReceiptOcrProvider(p: OCRProvider | null): void {
  ocrOverride = p;
}

/* ------------------------------- types -------------------------------- */

export type FieldConfidence = Record<(typeof BATCH_FIELDS)[number] | "account", number>;

export type ReviewItem = {
  id: string;
  date: string;
  accountId: string;
  accountName: string;
  currency: string;
  /** Signed minor units. */
  amount: string;
  payeeId: string | null;
  payeeName: string | null;
  rawPayee: string | null;
  categoryId: string | null;
  notes: string | null;
  categorizationSource: string | null;
  categorizationConfidence: number | null;
  /** Null for drafts that did not come from a receipt. */
  confidence: FieldConfidence | null;
  ocr: { provider: string | null; error: string | null; detectedCurrency: string | null } | null;
  attachment: { id: string; filename: string; mimeType: string; url: string } | null;
  createdAt: string;
};

export type UploadResult = { filename: string; attachmentId: string | null; error: string | null };

/* ------------------------------- upload -------------------------------- */

type BossSend = { send(name: string, data: object): Promise<unknown> };

function runningBoss(): Promise<BossSend> | undefined {
  return (globalThis as unknown as { __nwBoss?: Promise<BossSend> }).__nwBoss;
}

type Queued = { jobId: string; attachmentId: string };

async function enqueue(ctx: Context, attachmentId: string): Promise<Queued> {
  const [row] = await db
    .insert(jobLog)
    .values({
      householdId: ctx.householdId,
      name: RECEIPT_JOB,
      status: "running",
      meta: { attachmentId, state: "queued", userId: ctx.userId },
    })
    .returning({ id: jobLog.id });
  return { jobId: row.id, attachmentId };
}

/**
 * Store each file as an attachment and queue OCR. With pg-boss running the queue worker (or the minute cron) does the
 * OCR; otherwise it runs inline before this returns. Per-file failures are reported, not thrown.
 */
export async function uploadReceipts(
  ctx: Context,
  files: { name: string; bytes: Buffer; type?: string }[],
): Promise<UploadResult[]> {
  if (files.length === 0) throw new ValidationError("No files");
  if (files.length > MAX_RECEIPTS_PER_UPLOAD) {
    throw new ValidationError(`Upload at most ${MAX_RECEIPTS_PER_UPLOAD} receipts at a time`);
  }
  const results: UploadResult[] = [];
  const queued: Queued[] = [];
  for (const f of files) {
    try {
      const sniffed = sniffType(f.bytes, f.name);
      if (!sniffed || !RECEIPT_MIMES.has(sniffed)) {
        throw new ValidationError("Receipts must be JPEG, PNG, HEIC or PDF");
      }
      const att = await uploadAttachment(ctx, { filename: f.name, bytes: f.bytes, declaredType: f.type ?? "" });
      queued.push(await enqueue(ctx, att.id));
      results.push({ filename: f.name, attachmentId: att.id, error: null });
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      results.push({ filename: f.name, attachmentId: null, error: e.message });
    }
  }
  const boss = runningBoss();
  if (boss) {
    try {
      await (await boss).send(RECEIPT_JOB, {});
    } catch {
      // The minute cron sweeps anything left queued.
    }
  } else {
    for (const q of queued) await runReceiptJob(q.jobId, ctx);
  }
  return results;
}

/* --------------------------- job execution ---------------------------- */

type Claimed = { id: string; householdId: string; meta: { attachmentId?: string } };

async function claim(opts: { jobId?: string; limit: number }): Promise<Claimed[]> {
  const only = opts.jobId ? sql`and id = ${opts.jobId}` : sql``;
  return (await db.execute(sql`
    update job_log set meta = jsonb_set(meta, '{state}', '"claimed"')
    where id in (
      select id from job_log
      where name = ${RECEIPT_JOB} and status = 'running' and meta->>'state' = 'queued' ${only}
      order by started_at limit ${opts.limit} for update skip locked)
    returning id, household_id as "householdId", meta`)) as unknown as Claimed[];
}

async function finish(jobId: string, r: { ok: boolean; error?: string; transactionId?: string | null }) {
  await db
    .update(jobLog)
    .set({
      status: r.ok ? "succeeded" : "failed",
      error: r.error ?? null,
      finishedAt: new Date(),
      meta: sql`jsonb_set(coalesce(${jobLog.meta}, '{}'::jsonb), '{state}', '"done"') || ${JSON.stringify({ transactionId: r.transactionId ?? null })}::jsonb`,
    })
    .where(eq(jobLog.id, jobId));
}

async function execClaimed(row: Claimed, ctx: Context) {
  try {
    const r = await processReceipt(ctx, row.meta.attachmentId ?? "");
    await finish(row.id, r);
  } catch (e) {
    await finish(row.id, { ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Run one queued job in this process (used when pg-boss is not running). */
export async function runReceiptJob(jobId: string, ctx: Context): Promise<void> {
  const [row] = await claim({ jobId, limit: 1 });
  if (row) await execClaimed(row, ctx);
}

/** Queue worker body: process every queued receipt (all households) as the system actor. */
export async function runQueuedReceipts(limit = 10): Promise<{ processed: number }> {
  const rows = await claim({ limit });
  for (const row of rows) await execClaimed(row, await systemCtx(row.householdId));
  return { processed: rows.length };
}

/* ------------------------------- prepare ------------------------------- */

type Prepared = {
  accountId: string;
  currency: string;
  date: string;
  /** Signed minor units; null when the total was unreadable. */
  amount: bigint | null;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  source: CategorizeSource | "payee_default";
  categoryConfidence: number;
  merchantAliased: boolean;
};

const validDate = (d: string | null | undefined): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);

/** Read-only: pick the account, resolve payee, categorize. Throws ValidationError when no bank or cash account exists. */
const prepareDraft = defineService({
  name: "receipt.prepare",
  action: "transaction.create",
  write: false,
  input: z.object({
    merchant: z.string().nullable(),
    date: z.string().nullable(),
    total: z.string().nullable(),
    currency: z.string().nullable(),
  }),
  async handler(ctx, input, tx): Promise<Prepared> {
    const accounts = await tx
      .select()
      .from(account)
      .where(
        and(
          eq(account.householdId, ctx.householdId),
          isNull(account.deletedAt),
          eq(account.archived, false),
          inArray(account.type, ["bank", "cash"]),
        ),
      )
      .orderBy(asc(account.sortOrder), asc(account.createdAt));
    if (accounts.length === 0) throw new ValidationError("Add a bank or cash account before scanning receipts");

    const pool = input.currency ? accounts.filter((a) => a.currency === input.currency?.toUpperCase()) : [];
    const candidates = pool.length ? pool : accounts;
    const [last] = await tx
      .select({ accountId: transaction.accountId })
      .from(transaction)
      .where(
        and(
          eq(transaction.householdId, ctx.householdId),
          isNull(transaction.deletedAt),
          inArray(transaction.accountId, candidates.map((a) => a.id)),
        ),
      )
      .orderBy(desc(transaction.createdAt))
      .limit(1);
    const acct = candidates.find((a) => a.id === last?.accountId) ?? candidates[0];

    const [cur] = await tx.select().from(currencyTable).where(eq(currencyTable.code, acct.currency));
    const decimals = cur?.decimals ?? 2;
    let amount: bigint | null = null;
    if (input.total && /^\d+(\.\d+)?$/.test(input.total)) {
      const m = toMinor(input.total, decimals);
      amount = m === 0n ? null : -m;
    }

    const [hh] = await tx.select({ tz: household.timezone }).from(household).where(eq(household.id, ctx.householdId));
    const date = validDate(input.date) ? input.date : todayInTz(hh?.tz ?? "UTC");

    const merchant = input.merchant?.trim() || null;
    const p = merchant ? await resolvePayee(tx, ctx.householdId, merchant) : null;

    let categoryId: string | null = null;
    let source: Prepared["source"] = "none";
    let confidence = 0;
    if (merchant || amount !== null) {
      const r = await categorize(tx, ctx, {
        payee: p?.name ?? merchant,
        rawPayee: merchant,
        payeeId: p?.id ?? null,
        amount: amount ?? 0n,
        accountId: acct.id,
        currency: acct.currency,
        date,
      });
      if (r.categoryId) {
        categoryId = r.categoryId;
        source = r.source;
        confidence = r.confidence;
      }
    }
    if (!categoryId && p?.defaultCategoryId) {
      const [c] = await tx
        .select({ id: category.id })
        .from(category)
        .where(
          and(
            eq(category.id, p.defaultCategoryId),
            eq(category.householdId, ctx.householdId),
            isNull(category.deletedAt),
            eq(category.archived, false),
          ),
        );
      if (c) {
        categoryId = c.id;
        source = "payee_default";
        confidence = 0.9;
      }
    }
    return {
      accountId: acct.id,
      currency: acct.currency,
      date,
      amount,
      payeeId: p?.id ?? null,
      payeeName: p?.name ?? null,
      categoryId,
      source,
      categoryConfidence: confidence,
      merchantAliased: !!p,
    };
  },
});

/** Write step: tie draft and attachment together, record how the category was chosen, flag duplicates, notify. */
const linkDraft = defineService({
  name: "receipt.link",
  action: "transaction.update",
  write: true,
  input: z.object({
    transactionId: z.uuid(),
    attachmentId: z.uuid(),
    source: z.enum(["rule", "learned", "llm", "payee_default", "none"]),
    confidence: z.number().min(0).max(1),
    title: z.string().max(200),
  }),
  async handler(ctx, input, tx, { record }) {
    const [txBefore] = await tx
      .select()
      .from(transaction)
      .where(and(eq(transaction.id, input.transactionId), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
    const [attBefore] = await tx
      .select()
      .from(attachment)
      .where(and(eq(attachment.id, input.attachmentId), eq(attachment.householdId, ctx.householdId), isNull(attachment.deletedAt)));
    if (!txBefore || !attBefore) throw new NotFoundError("Receipt not found");

    const [txAfter] = await tx
      .update(transaction)
      .set({
        attachmentId: attBefore.id,
        categorizationSource: input.source === "none" ? null : input.source,
        categorizationConfidence: input.source === "none" ? null : input.confidence,
        updatedAt: new Date(),
      })
      .where(and(eq(transaction.id, txBefore.id), eq(transaction.householdId, ctx.householdId)))
      .returning();
    await record("transaction", txBefore.id, "update", txBefore, txAfter);
    const [attAfter] = await tx
      .update(attachment)
      .set({ transactionId: txBefore.id })
      .where(and(eq(attachment.id, attBefore.id), eq(attachment.householdId, ctx.householdId)))
      .returning();
    await record("attachment", attBefore.id, "update", attBefore, attAfter);

    if (txBefore.amount !== 0n) await checkDuplicates(tx, ctx, txBefore.id);
    await emit(tx, ctx.householdId, {
      type: "receipt_review",
      title: "Receipt ready for review",
      body: input.title,
      url: "/review",
      dedupeKey: `receipt:${txBefore.id}`,
    });
    return { id: txBefore.id };
  },
});

/* ------------------------------- process ------------------------------- */

const round = (n: number) => Math.round(n * 100) / 100;

async function runOcr(ctx: Context, attachmentId: string): Promise<{ ocr: OcrResult | null; provider: string | null; error: string | null; filename: string }> {
  let filename = "Receipt";
  try {
    const token = new URL(signedUrl(attachmentId), "http://local").searchParams.get("t") ?? "";
    const file = await readAttachment(ctx, { id: attachmentId, token });
    filename = file.filename;
    const provider = ocrOverride ?? (await getOcrProvider(ctx.householdId));
    const needsVision = file.mimeType === "image/heic" || file.mimeType === "application/pdf";
    if (provider.name === "tesseract" && needsVision) {
      return {
        ocr: null,
        provider: provider.name,
        filename,
        error: "HEIC and PDF receipts need a vision model. Set one up in Settings > Providers, or fill in the details by hand.",
      };
    }
    const ocr = await provider.extract({
      householdId: ctx.householdId,
      image: new Uint8Array(file.bytes),
      mimeType: file.mimeType,
    });
    return { ocr, provider: provider.name, error: null, filename };
  } catch (e) {
    if (e instanceof NotFoundError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    return { ocr: null, provider: null, filename, error: `Could not read this receipt (${msg}). Fill in the details by hand.` };
  }
}

/**
 * Run OCR for one attachment and create the draft. Never confirms. OCR failures still produce a draft with empty
 * fields and an error note. Returns ok:false only when no draft could be made (for example, no account exists).
 */
export async function processReceipt(
  ctx: Context,
  attachmentId: string,
): Promise<{ ok: boolean; transactionId: string | null; error?: string }> {
  let scan: Awaited<ReturnType<typeof runOcr>>;
  try {
    scan = await runOcr(ctx, attachmentId);
  } catch (e) {
    return { ok: false, transactionId: null, error: e instanceof Error ? e.message : String(e) };
  }
  const { ocr, error } = scan;
  try {
    const prep = await prepareDraft(ctx, {
      merchant: ocr?.merchant ?? null,
      date: ocr?.date ?? null,
      total: ocr?.total ?? null,
      currency: ocr?.currency ?? null,
    });
    const overall = ocr ? Math.min(1, Math.max(0, ocr.confidence)) : 0;
    const detected = ocr?.currency?.toUpperCase() ?? null;
    const confidence: FieldConfidence = {
      merchant: ocr?.merchant ? (prep.merchantAliased ? Math.max(overall, 0.95) : overall) : 0,
      date: validDate(ocr?.date) ? overall : 0,
      amount: prep.amount !== null ? overall : 0,
      currency: detected ? (detected === prep.currency ? overall : 0.3) : 0.5,
      category: prep.categoryId ? prep.categoryConfidence : 0,
      account: 0.5,
    };
    for (const k of Object.keys(confidence) as (keyof FieldConfidence)[]) confidence[k] = round(confidence[k]);

    const mismatch = detected && detected !== prep.currency ? ` Receipt currency is ${detected}, account is ${prep.currency}.` : "";
    const notes = (error ?? "") + mismatch || null;
    const draft = await createTransaction(ctx, {
      accountId: prep.accountId,
      date: prep.date,
      amount: prep.amount ?? 0n,
      status: "draft",
      categoryId: prep.categoryId,
      payeeId: prep.payeeId,
      rawPayee: ocr?.merchant?.trim() || null,
      notes: notes?.trim() || null,
      customFields: {
        ocrConfidence: confidence,
        ocr: { provider: scan.provider, error, detectedCurrency: detected, filename: scan.filename },
      },
    });
    const label = ocr?.merchant?.trim() || scan.filename;
    await linkDraft(ctx, {
      transactionId: draft.id,
      attachmentId,
      source: prep.source,
      confidence: prep.categoryConfidence,
      title: error ? `${label}: needs manual entry` : label,
    });
    return { ok: true, transactionId: draft.id, error: error ?? undefined };
  } catch (e) {
    return { ok: false, transactionId: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/* -------------------------------- review ------------------------------- */

/** All drafts (receipt-born or not) plus how many receipts are still being read. */
export const listReviewItems = defineService({
  name: "receipt.list",
  action: "transaction.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx): Promise<{ items: ReviewItem[]; processing: number }> {
    const rows = await tx
      .select({ t: transaction, payeeName: payee.name, accountName: account.name })
      .from(transaction)
      .innerJoin(account, and(eq(account.id, transaction.accountId), eq(account.householdId, ctx.householdId)))
      .leftJoin(payee, and(eq(payee.id, transaction.payeeId), eq(payee.householdId, ctx.householdId)))
      .where(and(eq(transaction.householdId, ctx.householdId), eq(transaction.status, "draft"), isNull(transaction.deletedAt)))
      .orderBy(desc(transaction.createdAt))
      .limit(200);
    const ids = rows.map((r) => r.t.id);
    const splits = ids.length
      ? await tx
          .select({ transactionId: transactionSplit.transactionId, categoryId: transactionSplit.categoryId })
          .from(transactionSplit)
          .where(and(eq(transactionSplit.householdId, ctx.householdId), inArray(transactionSplit.transactionId, ids)))
      : [];
    const catOf = new Map<string, string | null>();
    for (const s of splits) if (!catOf.has(s.transactionId)) catOf.set(s.transactionId, s.categoryId);
    const attIds = rows.map((r) => r.t.attachmentId).filter((x): x is string => !!x);
    const atts = attIds.length
      ? await tx
          .select()
          .from(attachment)
          .where(and(eq(attachment.householdId, ctx.householdId), inArray(attachment.id, attIds), isNull(attachment.deletedAt)))
      : [];
    const attOf = new Map(atts.map((a) => [a.id, a]));

    const items = rows.map(({ t, payeeName, accountName }): ReviewItem => {
      const cf = t.customFields as { ocrConfidence?: Partial<FieldConfidence>; ocr?: { provider?: string | null; error?: string | null; detectedCurrency?: string | null } };
      const a = t.attachmentId ? attOf.get(t.attachmentId) : undefined;
      return {
        id: t.id,
        date: t.date,
        accountId: t.accountId,
        accountName,
        currency: t.currency,
        amount: t.amount.toString(),
        payeeId: t.payeeId,
        payeeName: payeeName ?? null,
        rawPayee: t.rawPayee,
        categoryId: catOf.get(t.id) ?? null,
        notes: t.notes,
        categorizationSource: t.categorizationSource,
        categorizationConfidence: t.categorizationConfidence,
        confidence: cf.ocrConfidence
          ? { merchant: 0, date: 0, amount: 0, currency: 0, category: 0, account: 0, ...cf.ocrConfidence }
          : null,
        ocr: cf.ocr
          ? { provider: cf.ocr.provider ?? null, error: cf.ocr.error ?? null, detectedCurrency: cf.ocr.detectedCurrency ?? null }
          : null,
        attachment: a ? { id: a.id, filename: a.filename, mimeType: a.mimeType, url: signedUrl(a.id) } : null,
        createdAt: t.createdAt.toISOString(),
      };
    });

    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(jobLog)
      .where(
        and(
          eq(jobLog.householdId, ctx.householdId),
          eq(jobLog.name, RECEIPT_JOB),
          eq(jobLog.status, "running"),
          sql`${jobLog.meta}->>'state' in ('queued','claimed')`,
        ),
      );
    return { items, processing: n };
  },
});

/* ------------------------------- confirm ------------------------------- */

const confirmInput = z.object({
  id: z.uuid(),
  status: z.enum(["pending", "cleared"]).default("cleared"),
  edits: z
    .object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      /** Magnitude as a decimal string; sign stays negative (expense). */
      amount: z.string().trim().regex(/^\d+(\.\d+)?$/, "Enter a valid amount").optional(),
      accountId: z.uuid().optional(),
      categoryId: z.uuid().nullable().optional(),
      payeeName: z.string().trim().min(1).max(120).optional(),
    })
    .default({}),
});
export type ConfirmReceiptInput = z.input<typeof confirmInput>;

async function loadDraft(ctx: Context, id: string) {
  const [row] = await db
    .select({ t: transaction, payeeName: payee.name })
    .from(transaction)
    .leftJoin(payee, and(eq(payee.id, transaction.payeeId), eq(payee.householdId, ctx.householdId)))
    .where(and(eq(transaction.id, id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
  if (!row) throw new NotFoundError("Transaction not found");
  if (row.t.status !== "draft") throw new ConflictError("Transaction is not a draft");
  const [split] = await db
    .select({ categoryId: transactionSplit.categoryId })
    .from(transactionSplit)
    .where(and(eq(transactionSplit.transactionId, id), eq(transactionSplit.householdId, ctx.householdId)))
    .limit(1);
  return { ...row.t, payeeName: row.payeeName, categoryId: split?.categoryId ?? null };
}

async function accountDecimals(ctx: Context, accountId: string): Promise<number> {
  const [a] = await db
    .select({ currency: account.currency })
    .from(account)
    .where(and(eq(account.id, accountId), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!a) throw new NotFoundError("Account not found");
  const [c] = await db.select({ d: currencyTable.decimals }).from(currencyTable).where(eq(currencyTable.code, a.currency));
  return c?.d ?? 2;
}

/** After a human confirms: record manual category choice (feeds learning) and re-check duplicates with final values. */
const finalizeConfirm = defineService({
  name: "receipt.finalize",
  action: "transaction.update",
  write: true,
  input: z.object({ id: z.uuid(), categoryId: z.uuid().nullable() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(transaction)
      .where(and(eq(transaction.id, input.id), eq(transaction.householdId, ctx.householdId), isNull(transaction.deletedAt)));
    if (!before) throw new NotFoundError("Transaction not found");
    if (input.categoryId) {
      const [after] = await tx
        .update(transaction)
        .set({ categorizationSource: "manual", categorizationConfidence: 1, updatedAt: new Date() })
        .where(and(eq(transaction.id, input.id), eq(transaction.householdId, ctx.householdId)))
        .returning();
      await record("transaction", input.id, "update", before, after);
      await recordCorrectionTx(tx, ctx, record, { transactionId: input.id, categoryId: input.categoryId });
    }
    if (before.amount !== 0n) await checkDuplicates(tx, ctx, input.id);
    return { id: input.id };
  },
});

/** Human confirmation of a draft, optionally with edits. The only path from draft to pending/cleared. */
export async function confirmReceipt(ctx: Context, raw: ConfirmReceiptInput): Promise<{ id: string }> {
  const parsed = confirmInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid input");
  const { id, status, edits } = parsed.data;
  if (!ctx.userId || ctx.actor === "system") throw new ValidationError("Receipts are confirmed by a person");
  const d = await loadDraft(ctx, id);

  const targetAccount = edits.accountId ?? d.accountId;
  const decimals = await accountDecimals(ctx, targetAccount);
  const finalAmount = edits.amount !== undefined ? -toMinor(edits.amount, decimals) : d.amount;
  if (finalAmount === 0n) throw new ValidationError("Enter an amount before confirming");

  const patch: Parameters<typeof updateTransaction>[1] = { id };
  if (edits.accountId && edits.accountId !== d.accountId) patch.accountId = edits.accountId;
  if (edits.amount !== undefined) patch.amount = finalAmount;
  if (edits.date && edits.date !== d.date) patch.date = edits.date;
  if (edits.categoryId !== undefined && edits.categoryId !== d.categoryId) patch.categoryId = edits.categoryId;
  if (edits.payeeName && edits.payeeName.toLowerCase() !== (d.payeeName ?? "").toLowerCase()) {
    const p = await resolvePayee(db, ctx.householdId, edits.payeeName);
    if (p) patch.payeeId = p.id;
    else patch.payeeName = edits.payeeName;
  }
  if (Object.keys(patch).length > 1) await updateTransaction(ctx, patch);
  await confirmDraft(ctx, { id, status });
  const categoryChanged = edits.categoryId !== undefined && edits.categoryId !== d.categoryId;
  await finalizeConfirm(ctx, { id, categoryId: categoryChanged ? (edits.categoryId ?? null) : null });
  return { id };
}

/** Batch confirm. Only drafts whose every OCR field confidence is at least CONFIDENCE_OK; the rest are skipped. */
export async function confirmReceipts(
  ctx: Context,
  input: { ids: string[]; status?: "pending" | "cleared" },
): Promise<{ confirmed: string[]; skipped: { id: string; reason: string }[] }> {
  const confirmed: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of input.ids.slice(0, 100)) {
    try {
      const d = await loadDraft(ctx, id);
      const conf = (d.customFields as { ocrConfidence?: Partial<FieldConfidence> }).ocrConfidence;
      if (!conf || BATCH_FIELDS.some((f) => (conf[f] ?? 0) < CONFIDENCE_OK)) {
        skipped.push({ id, reason: "Needs a look before confirming" });
        continue;
      }
      await confirmReceipt(ctx, { id, status: input.status });
      confirmed.push(id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      skipped.push({ id, reason: e.message });
    }
  }
  return { confirmed, skipped };
}
