import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { tag } from "@/db/schema/categorization";
import { transaction, transactionTag } from "@/db/schema/transactions";
import type { Context } from "../context";
import { ConflictError, NotFoundError } from "../errors";
import { defineService, type Helpers } from "../service";

/** Audit snapshots are jsonb; bigint money columns must be stringified first. */
const snap = (v: unknown) =>
  v == null ? null : JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)));
const audit =
  (rec: Helpers["record"]): Helpers["record"] =>
  (entity, entityId, op, before, after) =>
    rec(entity, entityId, op, snap(before), snap(after));

type TagRow = typeof tag.$inferSelect;

/** Household-scoped, live tag lookup. Cross-household ids look missing. */
async function loadTag(tx: Tx, ctx: Context, id: string): Promise<TagRow> {
  const [row] = await tx
    .select()
    .from(tag)
    .where(and(eq(tag.id, id), eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt)));
  if (!row) throw new NotFoundError("Tag not found");
  return row;
}

/** Live tag names are unique per household (case-insensitive). */
async function assertUniqueName(tx: Tx, householdId: string, name: string, excludeId?: string) {
  const [dup] = await tx
    .select({ id: tag.id })
    .from(tag)
    .where(
      and(
        eq(tag.householdId, householdId),
        isNull(tag.deletedAt),
        sql`lower(${tag.name}) = lower(${name})`,
        excludeId ? ne(tag.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (dup) throw new ConflictError(`Tag "${name}" already exists`);
}

const tagName = z.string().trim().min(1).max(40);
const tagColor = z.string().trim().max(32);

export const createTag = defineService({
  name: "tag.create",
  action: "tag.create",
  write: true,
  input: z.object({ name: tagName, color: tagColor.nullish() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    await assertUniqueName(tx, ctx.householdId, input.name);
    const [row] = await tx
      .insert(tag)
      .values({ householdId: ctx.householdId, name: input.name, color: input.color ?? null })
      .returning();
    await record("tag", row.id, "create", null, row);
    return row;
  },
});

export const renameTag = defineService({
  name: "tag.rename",
  action: "tag.update",
  write: true,
  input: z.object({ id: z.uuid(), name: tagName }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const before = await loadTag(tx, ctx, input.id);
    if (input.name.toLowerCase() === before.name.toLowerCase()) return before;
    await assertUniqueName(tx, ctx.householdId, input.name, before.id);
    const [after] = await tx
      .update(tag)
      .set({ name: input.name })
      .where(and(eq(tag.id, before.id), eq(tag.householdId, ctx.householdId)))
      .returning();
    await record("tag", before.id, "update", before, after);
    return after;
  },
});

export const setTagColor = defineService({
  name: "tag.setColor",
  action: "tag.update",
  write: true,
  input: z.object({ id: z.uuid(), color: tagColor.nullable() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const before = await loadTag(tx, ctx, input.id);
    const [after] = await tx
      .update(tag)
      .set({ color: input.color })
      .where(and(eq(tag.id, before.id), eq(tag.householdId, ctx.householdId)))
      .returning();
    await record("tag", before.id, "update", before, after);
    return after;
  },
});

export const mergeTags = defineService({
  name: "tag.merge",
  action: "tag.merge",
  write: true,
  input: z
    .object({ sourceId: z.uuid(), targetId: z.uuid() })
    .refine((d) => d.sourceId !== d.targetId, "Cannot merge a tag into itself"),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    const hh = ctx.householdId;
    const source = await loadTag(tx, ctx, input.sourceId);
    const target = await loadTag(tx, ctx, input.targetId);

    const links = await tx
      .select()
      .from(transactionTag)
      .where(and(eq(transactionTag.tagId, source.id), eq(transactionTag.householdId, hh)));

    let duplicatesRemoved = 0;
    for (const link of links) {
      const [already] = await tx
        .select()
        .from(transactionTag)
        .where(
          and(
            eq(transactionTag.transactionId, link.transactionId),
            eq(transactionTag.tagId, target.id),
            eq(transactionTag.householdId, hh),
          ),
        );
      // transaction_tag has no own id; the audit entity id is the transaction.
      if (already) {
        // Join row only, no soft-delete column. Dropping the duplicate is the dedupe.
        await tx
          .delete(transactionTag)
          .where(
            and(
              eq(transactionTag.transactionId, link.transactionId),
              eq(transactionTag.tagId, source.id),
              eq(transactionTag.householdId, hh),
            ),
          );
        await record("transaction_tag", link.transactionId, "delete", link, null);
        duplicatesRemoved += 1;
      } else {
        const [after] = await tx
          .update(transactionTag)
          .set({ tagId: target.id })
          .where(
            and(
              eq(transactionTag.transactionId, link.transactionId),
              eq(transactionTag.tagId, source.id),
              eq(transactionTag.householdId, hh),
            ),
          )
          .returning();
        await record("transaction_tag", link.transactionId, "update", link, after);
      }
    }

    const [softDeleted] = await tx
      .update(tag)
      .set({ deletedAt: new Date() })
      .where(and(eq(tag.id, source.id), eq(tag.householdId, hh)))
      .returning();
    await record("tag", source.id, "delete", source, softDeleted);

    return { sourceId: source.id, targetId: target.id, linksMoved: links.length - duplicatesRemoved, duplicatesRemoved };
  },
});

export const deleteTag = defineService({
  name: "tag.delete",
  action: "tag.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record: rawRecord }) {
    const record = audit(rawRecord);
    // Soft delete. transaction_tag links stay so the change is reversible; readers filter tag.deletedAt.
    const before = await loadTag(tx, ctx, input.id);
    const [after] = await tx
      .update(tag)
      .set({ deletedAt: new Date() })
      .where(and(eq(tag.id, before.id), eq(tag.householdId, ctx.householdId)))
      .returning();
    await record("tag", before.id, "delete", before, after);
    return after;
  },
});

export const listTags = defineService({
  name: "tag.list",
  action: "tag.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(tag)
      .where(and(eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt)))
      .orderBy(asc(tag.name));

    // usageCount = links on live transactions.
    const usage = await tx
      .select({ tagId: transactionTag.tagId, count: sql<number>`count(*)::int` })
      .from(transactionTag)
      .innerJoin(transaction, eq(transaction.id, transactionTag.transactionId))
      .where(and(eq(transactionTag.householdId, ctx.householdId), isNull(transaction.deletedAt)))
      .groupBy(transactionTag.tagId);
    const usageById = new Map(usage.map((u) => [u.tagId, u.count]));

    return rows.map((r) => ({ ...r, usageCount: usageById.get(r.id) ?? 0 }));
  },
});
