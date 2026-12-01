"use server";

import { revalidatePath } from "next/cache";
import { AppError } from "@/server/errors";
import { getContext } from "@/server/auth/session";
import {
  createChannel,
  deleteChannel,
  listNotifications,
  markAllRead,
  markRead,
  saveRouting,
  testChannel,
  updateChannel,
} from "@/server/services/notifications";

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function run<T extends object>(fn: () => Promise<T>, revalidate = true): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    if (revalidate) revalidatePath("/settings/notifications");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export type NewChannelInput =
  | { type: "telegram"; name: string; botToken: string; chatId: string }
  | { type: "discord"; name: string; webhookUrl: string }
  | { type: "ntfy"; name: string; serverUrl: string; topic: string; token: string; allowPrivate: boolean }
  | { type: "webhook"; name: string; url: string; secret: string; allowPrivate: boolean };

export async function createChannelAction(input: NewChannelInput) {
  return run(async () => {
    const ctx = await getContext();
    const blank = <T extends string>(v: T) => (v.trim() === "" ? undefined : v.trim());
    switch (input.type) {
      case "telegram":
        return createChannel(ctx, {
          type: "telegram",
          name: input.name,
          config: { botToken: blank(input.botToken), chatId: input.chatId },
        });
      case "discord":
        return createChannel(ctx, { type: "discord", name: input.name, config: { webhookUrl: input.webhookUrl.trim() } });
      case "ntfy":
        return createChannel(ctx, {
          type: "ntfy",
          name: input.name,
          config: {
            serverUrl: blank(input.serverUrl) ?? "https://ntfy.sh",
            topic: input.topic,
            token: blank(input.token),
            allowPrivate: input.allowPrivate || undefined,
          },
        });
      case "webhook":
        return createChannel(ctx, {
          type: "webhook",
          name: input.name,
          config: { url: input.url.trim(), secret: blank(input.secret), allowPrivate: input.allowPrivate || undefined },
        });
    }
  });
}

export async function setChannelEnabledAction(id: string, enabled: boolean) {
  return run(async () => updateChannel(await getContext(), { id, enabled }));
}

export async function deleteChannelAction(id: string) {
  return run(async () => deleteChannel(await getContext(), { id }));
}

/** Always resolves: a failing channel is reported as a result so the UI can toast the error. */
export async function testChannelAction(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await testChannel(await getContext(), { id });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function saveRoutingAction(
  routes: { event: string; channelIds: string[] }[],
  quietHours: { start: string; end: string } | null,
) {
  return run(async () => {
    const saved = await saveRouting(await getContext(), {
      routes: routes as Parameters<typeof saveRouting>[1]["routes"],
      quietHours,
    });
    return { saved: saved.length };
  });
}

export type BellItem = {
  id: string;
  event: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  createdAt: string;
};

export async function fetchBellAction(): Promise<{ items: BellItem[]; unreadCount: number }> {
  const r = await listNotifications(await getContext(), { limit: 15, unreadOnly: false });
  return {
    unreadCount: r.unreadCount,
    items: r.items.map((n) => ({
      id: n.id,
      event: n.event,
      title: n.title,
      body: n.body,
      link: n.link,
      read: n.readAt !== null,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

export async function markReadAction(id: string) {
  return run(async () => markRead(await getContext(), { id }), false);
}

export async function markAllReadAction() {
  return run(async () => markAllRead(await getContext(), {}), false);
}
