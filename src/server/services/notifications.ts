import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db as defaultDb, type Db, type Tx } from "@/db";
import { household } from "@/db/schema/identity";
import {
  notification,
  notificationChannel,
  notificationDelivery,
  notificationRoute,
  type ChannelType,
} from "@/db/schema/notifications";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { periodRange } from "@/lib/dates";
import type { Context } from "../context";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { CHANNELS, sendVia } from "../notify/channels";
import { EVENT_TYPES } from "../notify/events";
import { HHMM, quietUntil } from "../notify/quiet";
import { defineService } from "../service";

export { EVENT_TYPES, EVENT_LABELS, CHANNEL_LABELS } from "../notify/events";
export type { EventType } from "../notify/events";

const MAX_ATTEMPTS = 3;
/** Wait after failed attempt 1 and 2. A third failure is final. */
const BACKOFF_MS = [60_000, 300_000];
/** A claimed delivery is invisible to other workers for this long if the worker dies mid-send. */
const LEASE_MS = 120_000;

const aad = (householdId: string) => `notification_channel:${householdId}`;

function requireAdmin(ctx: Context) {
  if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError("Only owners and admins can manage notification channels");
}

const eventEnum = z.enum(EVENT_TYPES);
const quietHoursSchema = z
  .object({
    start: z.string().regex(HHMM, "Use HH:MM (24 hour)"),
    end: z.string().regex(HHMM, "Use HH:MM (24 hour)"),
  })
  .nullable();

/* ---------------------------------- channels --------------------------------- */

export type ChannelView = { id: string; type: ChannelType; name: string; enabled: boolean; createdAt: Date };

const channelName = z.string().trim().min(1, "Name is required").max(60);

const createChannelInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("telegram"), name: channelName, config: CHANNELS.telegram.inputSchema }),
  z.object({ type: z.literal("discord"), name: channelName, config: CHANNELS.discord.inputSchema }),
  z.object({ type: z.literal("ntfy"), name: channelName, config: CHANNELS.ntfy.inputSchema }),
  z.object({ type: z.literal("webhook"), name: channelName, config: CHANNELS.webhook.inputSchema }),
]);

/** Fill server-generated values and validate against the stored-config schema. */
function finalizeConfig(type: ChannelType, input: unknown, previous?: Record<string, unknown>): Record<string, unknown> {
  let cfg = { ...(input as Record<string, unknown>) };
  if (type === "webhook" && !cfg.secret) cfg.secret = previous?.secret ?? randomBytes(32).toString("hex");
  if (type === "telegram" && !cfg.botToken && previous?.botToken) cfg = { ...cfg, botToken: previous.botToken };
  const parsed = CHANNELS[type].configSchema.safeParse(cfg);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid channel config");
  return parsed.data as Record<string, unknown>;
}

const toChannelView = (r: typeof notificationChannel.$inferSelect): ChannelView => ({
  id: r.id,
  type: r.type,
  name: r.name,
  enabled: r.enabled,
  createdAt: r.createdAt,
});

async function loadChannel(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(notificationChannel)
    .where(
      and(
        eq(notificationChannel.householdId, ctx.householdId),
        eq(notificationChannel.id, id),
        isNull(notificationChannel.deletedAt),
      ),
    );
  if (!row) throw new NotFoundError("Channel not found");
  return row;
}

/** Config is write-only. Returns the generated webhook secret exactly once. */
export const createChannel = defineService({
  name: "notification_channel.create",
  action: "notification_channel.create",
  write: true,
  input: createChannelInput,
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    const config = finalizeConfig(input.type, input.config);
    const [row] = await tx
      .insert(notificationChannel)
      .values({
        householdId: ctx.householdId,
        type: input.type,
        name: input.name,
        encryptedConfig: encryptJson(config, aad(ctx.householdId)),
      })
      .returning();
    const view = toChannelView(row);
    await record("notification_channel", row.id, "create", null, view);
    return { ...view, webhookSecret: input.type === "webhook" ? (config.secret as string) : undefined };
  },
});

export const updateChannel = defineService({
  name: "notification_channel.update",
  action: "notification_channel.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: channelName.optional(),
    enabled: z.boolean().optional(),
    /** Replaces the whole config. Omit to keep it. */
    config: z.unknown().optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    const before = await loadChannel(tx, ctx, input.id);
    const patch: Partial<typeof notificationChannel.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    if (input.config !== undefined) {
      const raw = CHANNELS[before.type].inputSchema.safeParse(input.config);
      if (!raw.success) throw new ValidationError(raw.error.issues[0]?.message ?? "Invalid channel config");
      const previous = decryptJson<Record<string, unknown>>(before.encryptedConfig, aad(ctx.householdId));
      patch.encryptedConfig = encryptJson(finalizeConfig(before.type, raw.data, previous), aad(ctx.householdId));
    }
    const [after] = await tx
      .update(notificationChannel)
      .set(patch)
      .where(and(eq(notificationChannel.householdId, ctx.householdId), eq(notificationChannel.id, input.id)))
      .returning();
    await record("notification_channel", input.id, "update", toChannelView(before), toChannelView(after));
    return toChannelView(after);
  },
});

export const deleteChannel = defineService({
  name: "notification_channel.delete",
  action: "notification_channel.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    const before = await loadChannel(tx, ctx, input.id);
    const now = new Date();
    const [after] = await tx
      .update(notificationChannel)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(notificationChannel.householdId, ctx.householdId), eq(notificationChannel.id, input.id)))
      .returning();
    await record("notification_channel", input.id, "delete", toChannelView(before), toChannelView(after));

    const routes = await tx.select().from(notificationRoute).where(eq(notificationRoute.householdId, ctx.householdId));
    for (const r of routes.filter((x) => x.channelIds.includes(input.id))) {
      const [upd] = await tx
        .update(notificationRoute)
        .set({ channelIds: r.channelIds.filter((c) => c !== input.id), updatedAt: now })
        .where(and(eq(notificationRoute.householdId, ctx.householdId), eq(notificationRoute.id, r.id)))
        .returning();
      await record("notification_route", r.id, "update", r, upd);
    }
    await tx
      .update(notificationDelivery)
      .set({ status: "failed", lastError: "Channel deleted", nextAttemptAt: null, updatedAt: now })
      .where(
        and(
          eq(notificationDelivery.householdId, ctx.householdId),
          eq(notificationDelivery.channelId, input.id),
          eq(notificationDelivery.status, "pending"),
        ),
      );
    return { id: input.id };
  },
});

/** Never includes config. */
export const listChannels = defineService({
  name: "notification_channel.list",
  action: "notification_channel.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(notificationChannel)
      .where(and(eq(notificationChannel.householdId, ctx.householdId), isNull(notificationChannel.deletedAt)))
      .orderBy(asc(notificationChannel.createdAt));
    return rows.map(toChannelView);
  },
});

/** Sends a test message straight through the channel (no delivery row). Failure is a result, not a throw. */
export const testChannel = defineService({
  name: "notification_channel.test",
  action: "notification_channel.test",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    requireAdmin(ctx);
    const row = await loadChannel(tx, ctx, input.id);
    try {
      const config = decryptJson(row.encryptedConfig, aad(ctx.householdId));
      await sendVia(row.type, config, {
        title: "NetWorthless test",
        body: "If you can read this, this channel works.",
        event: "test",
      });
      return { ok: true as const };
    } catch (e) {
      return { ok: false as const, error: errorText(e) };
    }
  },
});

/* ----------------------------------- routes ---------------------------------- */

export type RouteView = {
  event: (typeof EVENT_TYPES)[number];
  channelIds: string[];
  inApp: boolean;
  enabled: boolean;
  quietHours: { start: string; end: string } | null;
};

const toRouteView = (r: typeof notificationRoute.$inferSelect): RouteView => ({
  event: r.event,
  channelIds: r.channelIds,
  inApp: r.inApp,
  enabled: r.enabled,
  quietHours: r.quietStart && r.quietEnd ? { start: r.quietStart, end: r.quietEnd } : null,
});

async function assertChannels(tx: Tx, ctx: Context, ids: string[]) {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return wanted;
  const rows = await tx
    .select({ id: notificationChannel.id })
    .from(notificationChannel)
    .where(
      and(
        eq(notificationChannel.householdId, ctx.householdId),
        inArray(notificationChannel.id, wanted),
        isNull(notificationChannel.deletedAt),
      ),
    );
  if (rows.length !== wanted.length) throw new NotFoundError("Channel not found");
  return wanted;
}

type Recorder = (entity: string, id: string, op: "create" | "update", before: unknown, after: unknown) => Promise<void>;

async function upsertRoute(
  tx: Tx,
  ctx: Context,
  record: Recorder,
  p: {
    event: (typeof EVENT_TYPES)[number];
    channelIds?: string[];
    inApp?: boolean;
    enabled?: boolean;
    quietHours?: { start: string; end: string } | null;
  },
) {
  const [before] = await tx
    .select()
    .from(notificationRoute)
    .where(and(eq(notificationRoute.householdId, ctx.householdId), eq(notificationRoute.event, p.event)))
    .orderBy(asc(notificationRoute.createdAt))
    .limit(1);
  const set: Partial<typeof notificationRoute.$inferInsert> = {};
  if (p.channelIds !== undefined) set.channelIds = await assertChannels(tx, ctx, p.channelIds);
  if (p.inApp !== undefined) set.inApp = p.inApp;
  if (p.enabled !== undefined) set.enabled = p.enabled;
  if (p.quietHours !== undefined) {
    set.quietStart = p.quietHours?.start ?? null;
    set.quietEnd = p.quietHours?.end ?? null;
  }
  if (before) {
    const [after] = await tx
      .update(notificationRoute)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(notificationRoute.householdId, ctx.householdId), eq(notificationRoute.id, before.id)))
      .returning();
    await record("notification_route", after.id, "update", before, after);
    return after;
  }
  const [row] = await tx
    .insert(notificationRoute)
    .values({ householdId: ctx.householdId, event: p.event, ...set })
    .returning();
  await record("notification_route", row.id, "create", null, row);
  return row;
}

export const setRoute = defineService({
  name: "notification_route.set",
  action: "notification_route.update",
  write: true,
  input: z.object({
    event: eventEnum,
    channelIds: z.array(z.uuid()).max(20).optional(),
    inApp: z.boolean().optional(),
    enabled: z.boolean().optional(),
    quietHours: quietHoursSchema.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    return toRouteView(await upsertRoute(tx, ctx, record, input));
  },
});

/** Replaces the whole matrix and applies one quiet-hours window to every event. */
export const saveRouting = defineService({
  name: "notification_route.save",
  action: "notification_route.update",
  write: true,
  input: z.object({
    routes: z.array(z.object({ event: eventEnum, channelIds: z.array(z.uuid()).max(20) })).max(EVENT_TYPES.length),
    quietHours: quietHoursSchema,
  }),
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    const out: RouteView[] = [];
    for (const r of input.routes) {
      out.push(toRouteView(await upsertRoute(tx, ctx, record, { event: r.event, channelIds: r.channelIds, quietHours: input.quietHours })));
    }
    return out;
  },
});

export const deleteRoute = defineService({
  name: "notification_route.delete",
  action: "notification_route.update",
  write: true,
  input: z.object({ event: eventEnum }),
  async handler(ctx, input, tx, { record }) {
    requireAdmin(ctx);
    const rows = await tx
      .select()
      .from(notificationRoute)
      .where(and(eq(notificationRoute.householdId, ctx.householdId), eq(notificationRoute.event, input.event)));
    if (rows.length === 0) throw new NotFoundError("Route not found");
    for (const before of rows) {
      const [after] = await tx
        .update(notificationRoute)
        .set({ channelIds: [], enabled: false, updatedAt: new Date() })
        .where(and(eq(notificationRoute.householdId, ctx.householdId), eq(notificationRoute.id, before.id)))
        .returning();
      await record("notification_route", before.id, "update", before, after);
    }
    return { event: input.event };
  },
});

export const listRoutes = defineService({
  name: "notification_route.list",
  action: "notification_route.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(notificationRoute)
      .where(eq(notificationRoute.householdId, ctx.householdId))
      .orderBy(asc(notificationRoute.createdAt));
    return rows.map(toRouteView);
  },
});

/* ------------------------------- in-app inbox -------------------------------- */

export type NotificationView = {
  id: string;
  event: (typeof EVENT_TYPES)[number];
  title: string;
  body: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
};

const visibleTo = (ctx: Context) =>
  and(
    eq(notification.householdId, ctx.householdId),
    or(isNull(notification.userId), eq(notification.userId, ctx.userId)),
  );

export const listNotifications = defineService({
  name: "notification.list",
  action: "notification.read",
  write: false,
  input: z.object({ limit: z.number().int().min(1).max(100).default(20), unreadOnly: z.boolean().default(false) }),
  async handler(ctx, input, tx) {
    const where = input.unreadOnly ? and(visibleTo(ctx), isNull(notification.readAt)) : visibleTo(ctx);
    const rows = await tx.select().from(notification).where(where).orderBy(desc(notification.createdAt)).limit(input.limit);
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(notification)
      .where(and(visibleTo(ctx), isNull(notification.readAt)));
    const items: NotificationView[] = rows.map((r) => ({
      id: r.id,
      event: r.event,
      title: r.title,
      body: r.body,
      link: r.link,
      readAt: r.readAt,
      createdAt: r.createdAt,
    }));
    return { items, unreadCount: n };
  },
});

export const markRead = defineService({
  name: "notification.mark_read",
  action: "notification.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const rows = await tx
      .update(notification)
      .set({ readAt: sql`coalesce(${notification.readAt}, now())` })
      .where(and(visibleTo(ctx), eq(notification.id, input.id)))
      .returning({ id: notification.id });
    if (rows.length === 0) throw new NotFoundError("Notification not found");
    return { id: input.id };
  },
});

export const markAllRead = defineService({
  name: "notification.mark_all_read",
  action: "notification.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .update(notification)
      .set({ readAt: new Date() })
      .where(and(visibleTo(ctx), isNull(notification.readAt)))
      .returning({ id: notification.id });
    return { count: rows.length };
  },
});

/** Delivery log, newest first. */
export const listDeliveries = defineService({
  name: "notification_delivery.list",
  action: "notification_delivery.read",
  write: false,
  input: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
  async handler(ctx, input, tx) {
    return tx
      .select({
        id: notificationDelivery.id,
        status: notificationDelivery.status,
        attempts: notificationDelivery.attempts,
        lastError: notificationDelivery.lastError,
        nextAttemptAt: notificationDelivery.nextAttemptAt,
        createdAt: notificationDelivery.createdAt,
        updatedAt: notificationDelivery.updatedAt,
        title: notification.title,
        event: notification.event,
        channelName: notificationChannel.name,
        channelType: notificationChannel.type,
      })
      .from(notificationDelivery)
      .innerJoin(
        notification,
        and(eq(notification.id, notificationDelivery.notificationId), eq(notification.householdId, ctx.householdId)),
      )
      .innerJoin(
        notificationChannel,
        and(eq(notificationChannel.id, notificationDelivery.channelId), eq(notificationChannel.householdId, ctx.householdId)),
      )
      .where(eq(notificationDelivery.householdId, ctx.householdId))
      .orderBy(desc(notificationDelivery.createdAt))
      .limit(input.limit);
  },
});

/* ----------------------------- emit and delivery ----------------------------- */

export type NotifyEvent = {
  type: (typeof EVENT_TYPES)[number];
  title: string;
  body?: string;
  url?: string;
  /** At most one notification per key, event and household calendar day. */
  dedupeKey?: string;
};

/**
 * System entry point (jobs, other services). Always creates the in-app row, then queues one delivery per routed
 * channel. Deliveries inside quiet hours are scheduled for the end of the window. Pass the caller's tx to make the
 * notification atomic with the change that caused it.
 */
export async function emit(dbOrTx: Db | Tx, householdId: string, event: NotifyEvent, now: Date = new Date()) {
  const q = dbOrTx as Tx;
  if (!EVENT_TYPES.includes(event.type)) throw new ValidationError("Unknown event type");
  const [hh] = await q.select({ timezone: household.timezone }).from(household).where(eq(household.id, householdId));
  if (!hh) throw new NotFoundError("Household not found");
  const tz = hh.timezone;

  if (event.dedupeKey) {
    const dayStart = periodRange("day", tz, { now }).start;
    const [dup] = await q
      .select({ id: notification.id })
      .from(notification)
      .where(
        and(
          eq(notification.householdId, householdId),
          eq(notification.event, event.type),
          sql`${notification.data}->>'dedupeKey' = ${event.dedupeKey}`,
          gte(notification.createdAt, dayStart),
        ),
      )
      .limit(1);
    if (dup) return { id: dup.id, deduped: true, deliveries: 0 };
  }

  const [created] = await q
    .insert(notification)
    .values({
      householdId,
      event: event.type,
      title: event.title,
      body: event.body ?? null,
      link: event.url ?? null,
      data: event.dedupeKey ? { dedupeKey: event.dedupeKey } : {},
      createdAt: now,
    })
    .returning({ id: notification.id });

  const routes = await q
    .select()
    .from(notificationRoute)
    .where(
      and(
        eq(notificationRoute.householdId, householdId),
        eq(notificationRoute.event, event.type),
        eq(notificationRoute.enabled, true),
      ),
    );
  const due = new Map<string, Date>();
  for (const r of routes) {
    const until = quietUntil(now, tz, r.quietStart, r.quietEnd);
    const at = until ?? now;
    for (const cid of r.channelIds) {
      const cur = due.get(cid);
      if (!cur || at < cur) due.set(cid, at);
    }
  }
  if (due.size === 0) return { id: created.id, deduped: false, deliveries: 0 };

  const channels = await q
    .select({ id: notificationChannel.id })
    .from(notificationChannel)
    .where(
      and(
        eq(notificationChannel.householdId, householdId),
        inArray(notificationChannel.id, [...due.keys()]),
        eq(notificationChannel.enabled, true),
        isNull(notificationChannel.deletedAt),
      ),
    );
  if (channels.length > 0) {
    await q.insert(notificationDelivery).values(
      channels.map((c) => ({
        householdId,
        notificationId: created.id,
        channelId: c.id,
        status: "pending" as const,
        nextAttemptAt: due.get(c.id) as Date,
      })),
    );
  }
  return { id: created.id, deduped: false, deliveries: channels.length };
}

function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.slice(0, 500);
}

function absoluteUrl(link: string | null): string | undefined {
  if (!link) return undefined;
  if (!link.startsWith("/")) return link;
  const base = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  return base ? `${base.replace(/\/$/, "")}${link}` : link;
}

/**
 * Sends due deliveries (status pending, next_attempt_at <= now). Up to 3 attempts, then `failed`; retries wait
 * 1 then 5 minutes. Safe to run from several workers: rows are claimed with SKIP LOCKED and a lease.
 */
export async function deliverPending(opts: { now?: Date; limit?: number; db?: Db } = {}) {
  const d = opts.db ?? defaultDb;
  const now = opts.now ?? new Date();
  const claimed = await d.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(notificationDelivery)
      .where(and(eq(notificationDelivery.status, "pending"), lte(notificationDelivery.nextAttemptAt, now)))
      .orderBy(asc(notificationDelivery.nextAttemptAt))
      .limit(opts.limit ?? 50)
      .for("update", { skipLocked: true });
    if (rows.length > 0) {
      await tx
        .update(notificationDelivery)
        .set({ nextAttemptAt: new Date(now.getTime() + LEASE_MS) })
        .where(inArray(notificationDelivery.id, rows.map((r) => r.id)));
    }
    return rows;
  });

  const result = { sent: 0, retried: 0, failed: 0 };
  for (const del of claimed) {
    let error: string | null = null;
    try {
      const [ch] = await d
        .select()
        .from(notificationChannel)
        .where(
          and(
            eq(notificationChannel.householdId, del.householdId),
            eq(notificationChannel.id, del.channelId),
            isNull(notificationChannel.deletedAt),
          ),
        );
      const [note] = await d
        .select()
        .from(notification)
        .where(and(eq(notification.householdId, del.householdId), eq(notification.id, del.notificationId)));
      if (!ch || !ch.enabled) throw new Error("Channel is disabled or deleted");
      if (!note) throw new Error("Notification no longer exists");
      await sendVia(ch.type, decryptJson(ch.encryptedConfig, aad(del.householdId)), {
        title: note.title,
        body: note.body ?? "",
        url: absoluteUrl(note.link),
        event: note.event,
      });
    } catch (e) {
      error = errorText(e);
    }

    const attempts = del.attempts + 1;
    const patch: Partial<typeof notificationDelivery.$inferInsert> = { attempts, updatedAt: new Date() };
    if (error === null) {
      Object.assign(patch, { status: "sent", lastError: null, nextAttemptAt: null });
      result.sent += 1;
    } else if (attempts >= MAX_ATTEMPTS) {
      Object.assign(patch, { status: "failed", lastError: error, nextAttemptAt: null });
      result.failed += 1;
    } else {
      const wait = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
      Object.assign(patch, { status: "pending", lastError: error, nextAttemptAt: new Date(now.getTime() + wait) });
      result.retried += 1;
    }
    await d
      .update(notificationDelivery)
      .set(patch)
      .where(and(eq(notificationDelivery.householdId, del.householdId), eq(notificationDelivery.id, del.id)));
  }
  return result;
}
