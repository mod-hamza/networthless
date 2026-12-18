import { randomInt } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { telegramLink } from "@/db/schema/agent";
import { householdMember, user } from "@/db/schema/identity";
import { hashToken } from "@/lib/crypto";
import type { Context } from "../context";
import { NotFoundError } from "../errors";
import { defineService } from "../service";

export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const PENDING_PREFIX = "pending:";

const codeHash = (code: string) => hashToken(`telegram-link:${code}`);
const view = (r: typeof telegramLink.$inferSelect) => ({
  id: r.id,
  username: r.username,
  linkedAt: r.linkedAt,
  chatSuffix: r.chatId.slice(-4),
});

/** One pending code per person. A new code replaces the old one. Only the hash is stored (the schema has no column for the code itself). */
export const createLinkCode = defineService({
  name: "telegramLink.createCode",
  action: "telegram_link.create",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    await tx
      .delete(telegramLink)
      .where(and(eq(telegramLink.householdId, ctx.householdId), eq(telegramLink.userId, ctx.userId), isNull(telegramLink.linkedAt)));
    const live = await tx
      .select({ h: telegramLink.linkCodeHash })
      .from(telegramLink)
      .where(and(isNull(telegramLink.linkedAt), gt(telegramLink.createdAt, new Date(Date.now() - LINK_CODE_TTL_MS))));
    const used = new Set(live.map((r) => r.h));
    let code = "";
    do code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    while (used.has(codeHash(code)));
    const [row] = await tx
      .insert(telegramLink)
      .values({
        householdId: ctx.householdId,
        userId: ctx.userId,
        chatId: `${PENDING_PREFIX}${crypto.randomUUID()}`,
        linkCodeHash: codeHash(code),
      })
      .returning();
    return { code, expiresAt: new Date(row.createdAt.getTime() + LINK_CODE_TTL_MS) };
  },
});

export const listLinks = defineService({
  name: "telegramLink.list",
  action: "telegram_link.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(telegramLink)
      .where(and(eq(telegramLink.householdId, ctx.householdId), eq(telegramLink.userId, ctx.userId), isNotNull(telegramLink.linkedAt), isNull(telegramLink.revokedAt)))
      .orderBy(desc(telegramLink.linkedAt));
    return rows.map(view);
  },
});

/** Revokes the link and frees the chat id so the chat can link again. */
export const unlink = defineService({
  name: "telegramLink.unlink",
  action: "telegram_link.delete",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const where = and(
      eq(telegramLink.id, input.id),
      eq(telegramLink.householdId, ctx.householdId),
      eq(telegramLink.userId, ctx.userId),
      isNull(telegramLink.revokedAt),
    );
    const [before] = await tx.select().from(telegramLink).where(where);
    if (!before) throw new NotFoundError("Link not found");
    const [after] = await tx
      .update(telegramLink)
      .set({ revokedAt: new Date(), chatId: `revoked:${before.id}`, linkCodeHash: null })
      .where(and(eq(telegramLink.id, before.id), eq(telegramLink.householdId, ctx.householdId)))
      .returning();
    await record("telegram_link", before.id, "update", view(before), view(after));
    return { unlinked: true };
  },
});

/* ---------------------------------------------------------------- */
/* Pre-auth helpers for the bot (no session exists in a Telegram chat) */
/* ---------------------------------------------------------------- */

/** Consume a code for this chat. Returns the owner of the code, or null for any failure (wrong, expired, used). */
export async function confirmLink(args: { code: string; chatId: string; username?: string | null }): Promise<{ householdId: string; userId: string } | null> {
  const code = args.code.trim();
  if (!/^\d{6}$/.test(code)) return null;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(telegramLink)
      .set({ linkCodeHash: null, linkedAt: new Date(), chatId: sql`${telegramLink.id}::text`, username: args.username ?? null })
      .where(
        and(
          eq(telegramLink.linkCodeHash, codeHash(code)),
          isNull(telegramLink.linkedAt),
          isNull(telegramLink.revokedAt),
          gt(telegramLink.createdAt, new Date(Date.now() - LINK_CODE_TTL_MS)),
        ),
      )
      .returning();
    if (!row) return null;
    // Free the chat id if it was linked before (re-link replaces), then claim it.
    await tx
      .update(telegramLink)
      .set({ revokedAt: new Date(), chatId: sql`'revoked:' || ${telegramLink.id}::text` })
      .where(and(eq(telegramLink.chatId, args.chatId), isNull(telegramLink.revokedAt)));
    await tx.update(telegramLink).set({ chatId: args.chatId }).where(eq(telegramLink.id, row.id));
    return { householdId: row.householdId, userId: row.userId };
  });
}

export type LinkedChat = { linkId: string; ctx: Context };

/** The user Context behind a chat id, or null when the chat is unknown, revoked, or the member is gone. */
export async function resolveChat(chatId: string): Promise<LinkedChat | null> {
  const [row] = await db
    .select({ link: telegramLink, role: householdMember.role })
    .from(telegramLink)
    .innerJoin(user, and(eq(user.id, telegramLink.userId), isNull(user.deletedAt)))
    .innerJoin(householdMember, and(eq(householdMember.userId, telegramLink.userId), eq(householdMember.householdId, telegramLink.householdId)))
    .where(and(eq(telegramLink.chatId, chatId), isNotNull(telegramLink.linkedAt), isNull(telegramLink.revokedAt)));
  if (!row) return null;
  return { linkId: row.link.id, ctx: { userId: row.link.userId, householdId: row.link.householdId, role: row.role, actor: "user" } };
}

/** Chat ids of every active link in a household (for proactive messages). */
export async function chatIdsForHousehold(householdId: string): Promise<string[]> {
  const rows = await db
    .select({ chatId: telegramLink.chatId })
    .from(telegramLink)
    .where(and(eq(telegramLink.householdId, householdId), isNotNull(telegramLink.linkedAt), isNull(telegramLink.revokedAt)));
  return rows.map((r) => r.chatId);
}
