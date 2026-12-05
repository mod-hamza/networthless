import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, makeUser } from "./helpers";
import { notification, notificationChannel, notificationDelivery } from "@/db/schema/notifications";
import { NotFoundError } from "@/server/errors";
import {
  createChannel,
  deleteChannel,
  deliverPending,
  emit,
  listChannels,
  listDeliveries,
  listNotifications,
  listRoutes,
  markAllRead,
  markRead,
  saveRouting,
  setRoute,
  testChannel,
  updateChannel,
} from "@/server/services/notifications";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));

const fetchMock = vi.fn();
let seq = 0;
const hookUrl = () => `https://93.184.216.34/hook/${Date.now()}-${++seq}`;
const ok = () => new Response("ok", { status: 200 });
const callsTo = (url: string) => fetchMock.mock.calls.filter((c) => String(c[0]) === url);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  // Keep leftovers from one test away from the next test's deliverPending().
  await db.update(notificationDelivery).set({ status: "failed" }).where(eq(notificationDelivery.status, "pending"));
});

async function setup(opts: { timezone?: string; url?: string } = {}) {
  const u = await makeUser({ timezone: opts.timezone });
  const url = opts.url ?? hookUrl();
  const ch = await createChannel(u.ctx, { type: "webhook", name: "Hook", config: { url } });
  await setRoute(u.ctx, { event: "bill_due", channelIds: [ch.id] });
  return { ...u, ch, url };
}

const deliveriesOf = (householdId: string) =>
  db.select().from(notificationDelivery).where(eq(notificationDelivery.householdId, householdId));

describe("webhook channel", () => {
  it("signs the raw body with the channel secret and returns the secret once", async () => {
    const { ctx, ch, url } = await setup();
    expect(ch.webhookSecret).toMatch(/^[0-9a-f]{64}$/);

    await emit(db, ctx.householdId, { type: "bill_due", title: "Rent due", body: "1200 on the 1st", url: "/bills" });
    const r = await deliverPending();
    expect(r.sent).toBeGreaterThanOrEqual(1);

    const calls = callsTo(url);
    expect(calls).toHaveLength(1);
    const init = calls[0][1] as RequestInit & { headers: Record<string, string> };
    const sig = init.headers["X-NetWorthless-Signature"];
    expect(sig).toBe(`sha256=${createHmac("sha256", ch.webhookSecret as string).update(init.body as string).digest("hex")}`);
    expect(JSON.parse(init.body as string)).toMatchObject({ event: "bill_due", title: "Rent due", body: "1200 on the 1st" });
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const [d] = await deliveriesOf(ctx.householdId);
    expect(d.status).toBe("sent");
    expect(d.attempts).toBe(1);
    expect(d.lastError).toBeNull();
  });

  it("never exposes config, and stores it encrypted", async () => {
    const { ctx, ch } = await setup();
    const list = await listChannels(ctx, {});
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(["createdAt", "enabled", "id", "name", "type"]);
    expect(JSON.stringify(list)).not.toContain(ch.webhookSecret as string);

    const [row] = await db.select().from(notificationChannel).where(eq(notificationChannel.id, ch.id));
    expect(Buffer.from(row.encryptedConfig).includes(Buffer.from(ch.webhookSecret as string))).toBe(false);
    expect(Buffer.from(row.encryptedConfig).includes(Buffer.from("93.184.216.34"))).toBe(false);
  });

  it("keeps the secret when config is replaced without one", async () => {
    const { ctx, ch } = await setup();
    const url2 = hookUrl();
    await updateChannel(ctx, { id: ch.id, config: { url: url2 } });
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" });
    await deliverPending();
    const calls = callsTo(url2);
    expect(calls).toHaveLength(1);
    const init = calls[0][1] as { headers: Record<string, string>; body: string };
    expect(init.headers["X-NetWorthless-Signature"]).toBe(
      `sha256=${createHmac("sha256", ch.webhookSecret as string).update(init.body).digest("hex")}`,
    );
  });

  it("blocks private targets at send time unless allowPrivate", async () => {
    const u = await makeUser();
    const blocked = await createChannel(u.ctx, { type: "webhook", name: "Inner", config: { url: "http://10.0.0.5/x" } });
    await setRoute(u.ctx, { event: "anomaly", channelIds: [blocked.id] });
    await emit(db, u.ctx.householdId, { type: "anomaly", title: "t", body: "b" });
    await deliverPending();
    expect(fetchMock).not.toHaveBeenCalled();
    const [d] = await deliveriesOf(u.ctx.householdId);
    expect(d.status).toBe("pending");
    expect(d.lastError).toMatch(/private/i);

    const t = await testChannel(u.ctx, { id: blocked.id });
    expect(t).toMatchObject({ ok: false });

    await updateChannel(u.ctx, { id: blocked.id, config: { url: "http://10.0.0.5/x", allowPrivate: true } });
    const t2 = await testChannel(u.ctx, { id: blocked.id });
    expect(t2).toEqual({ ok: true });
    expect(callsTo("http://10.0.0.5/x")).toHaveLength(1);
  });
});

describe("other channels", () => {
  it("telegram uses the configured token and never leaks it in errors", async () => {
    const u = await makeUser();
    const ch = await createChannel(u.ctx, { type: "telegram", name: "TG", config: { botToken: "123:SECRETTOKEN", chatId: "42" } });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await testChannel(u.ctx, { id: ch.id })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.telegram.org/bot123%3ASECRETTOKEN/sendMessage");
    expect(JSON.parse((init as { body: string }).body)).toMatchObject({ chat_id: "42" });

    fetchMock.mockResolvedValueOnce(new Response("bad token 123:SECRETTOKEN", { status: 401 }));
    const bad = await testChannel(u.ctx, { id: ch.id });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain("SECRETTOKEN");
  });

  it("telegram falls back to TELEGRAM_BOT_TOKEN", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "999:ENVTOKEN");
    const u = await makeUser();
    const ch = await createChannel(u.ctx, { type: "telegram", name: "TG", config: { chatId: "7" } });
    expect(await testChannel(u.ctx, { id: ch.id })).toEqual({ ok: true });
    expect(String(fetchMock.mock.calls[0][0])).toContain("999%3AENVTOKEN");
    vi.unstubAllEnvs();
  });

  it("ntfy posts JSON with bearer token; discord posts content", async () => {
    const u = await makeUser();
    const n = await createChannel(u.ctx, {
      type: "ntfy",
      name: "ntfy",
      config: { serverUrl: "https://93.184.216.34", topic: "nw-alerts", token: "tk_abc" },
    });
    expect(await testChannel(u.ctx, { id: n.id })).toEqual({ ok: true });
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string>; body: string };
    expect(init.headers.authorization).toBe("Bearer tk_abc");
    expect(JSON.parse(init.body)).toMatchObject({ topic: "nw-alerts", title: "NetWorthless test" });

    const d = await createChannel(u.ctx, {
      type: "discord",
      name: "disc",
      config: { webhookUrl: "https://discord.com/api/webhooks/1/abc" },
    });
    expect(await testChannel(u.ctx, { id: d.id })).toEqual({ ok: true });
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://discord.com/api/webhooks/1/abc");
    await expect(
      createChannel(u.ctx, { type: "discord", name: "evil", config: { webhookUrl: "https://evil.example/api/webhooks/1/a" } }),
    ).rejects.toThrow(/Discord/);
  });

  it("treats redirects as failures and reports timeouts", async () => {
    const { ctx, ch } = await setup();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }));
    const r = await testChannel(ctx, { id: ch.id });
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/redirect/i);

    const err = new Error("aborted");
    err.name = "TimeoutError";
    fetchMock.mockRejectedValueOnce(err);
    const t = await testChannel(ctx, { id: ch.id });
    expect((t as { error: string }).error).toMatch(/timed out/i);
  });
});

describe("delivery retries", () => {
  it("retries with backoff then marks failed after 3 attempts", async () => {
    const { ctx, url } = await setup();
    const t0 = new Date("2030-03-04T12:00:00Z");
    fetchMock.mockImplementation(async () => new Response("boom", { status: 500 }));
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" }, t0);

    expect(await deliverPending({ now: t0 })).toMatchObject({ retried: 1, sent: 0, failed: 0 });
    let [d] = await deliveriesOf(ctx.householdId);
    expect(d.status).toBe("pending");
    expect(d.attempts).toBe(1);
    expect(d.lastError).toMatch(/500/);
    expect(d.nextAttemptAt?.getTime()).toBe(t0.getTime() + 60_000);

    // Not due yet.
    expect(await deliverPending({ now: new Date(t0.getTime() + 30_000) })).toEqual({ sent: 0, retried: 0, failed: 0 });
    expect(callsTo(url)).toHaveLength(1);

    const t1 = new Date(t0.getTime() + 61_000);
    expect(await deliverPending({ now: t1 })).toMatchObject({ retried: 1 });
    [d] = await deliveriesOf(ctx.householdId);
    expect(d.attempts).toBe(2);
    expect(d.nextAttemptAt?.getTime()).toBe(t1.getTime() + 300_000);

    const t2 = new Date(t1.getTime() + 301_000);
    expect(await deliverPending({ now: t2 })).toMatchObject({ failed: 1 });
    [d] = await deliveriesOf(ctx.householdId);
    expect(d.status).toBe("failed");
    expect(d.attempts).toBe(3);
    expect(d.nextAttemptAt).toBeNull();
    expect(callsTo(url)).toHaveLength(3);

    // Terminal: nothing more is sent.
    expect(await deliverPending({ now: new Date(t2.getTime() + 3_600_000) })).toEqual({ sent: 0, retried: 0, failed: 0 });

    const log = await listDeliveries(ctx, { limit: 50 });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: "failed", attempts: 3, channelName: "Hook", title: "t" });
  });

  it("succeeds on a later attempt", async () => {
    const { ctx } = await setup();
    const t0 = new Date("2030-03-04T12:00:00Z");
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 503 })).mockImplementation(async () => ok());
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" }, t0);
    await deliverPending({ now: t0 });
    expect(await deliverPending({ now: new Date(t0.getTime() + 61_000) })).toMatchObject({ sent: 1 });
    const [d] = await deliveriesOf(ctx.householdId);
    expect(d).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  it("fails fast when the channel was disabled", async () => {
    const { ctx, ch, url } = await setup();
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" });
    await updateChannel(ctx, { id: ch.id, enabled: false });
    await deliverPending();
    expect(callsTo(url)).toHaveLength(0);
    const [d] = await deliveriesOf(ctx.householdId);
    expect(d.lastError).toMatch(/disabled/);
  });

  it("deleting a channel cancels pending deliveries and drops it from routes", async () => {
    const { ctx, ch } = await setup();
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" });
    await deleteChannel(ctx, { id: ch.id });
    const [d] = await deliveriesOf(ctx.householdId);
    expect(d).toMatchObject({ status: "failed", lastError: "Channel deleted" });
    const routes = await listRoutes(ctx, {});
    expect(routes.find((r) => r.event === "bill_due")?.channelIds).toEqual([]);
    expect(await listChannels(ctx, {})).toHaveLength(0);
  });
});

describe("quiet hours", () => {
  it("defers deliveries inside the window until it ends (UTC household)", async () => {
    const { ctx, url } = await setup();
    await saveRouting(ctx, { routes: [{ event: "bill_due", channelIds: (await listRoutes(ctx, {}))[0].channelIds }], quietHours: { start: "22:00", end: "07:00" } });

    const night = new Date("2030-01-01T23:30:00Z");
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "b" }, night);
    const [d] = await deliveriesOf(ctx.householdId);
    expect(d.nextAttemptAt?.toISOString()).toBe("2030-01-02T07:00:00.000Z");

    expect(await deliverPending({ now: new Date("2030-01-02T06:59:00Z") })).toEqual({ sent: 0, retried: 0, failed: 0 });
    expect(callsTo(url)).toHaveLength(0);
    expect(await deliverPending({ now: new Date("2030-01-02T07:00:00Z") })).toMatchObject({ sent: 1 });
    expect(callsTo(url)).toHaveLength(1);

    // In-app row exists immediately regardless.
    const inbox = await listNotifications(ctx, { limit: 20, unreadOnly: false });
    expect(inbox.unreadCount).toBe(1);
  });

  it("uses the household timezone and handles the early-morning half of a wrapped window", async () => {
    const { ctx } = await setup({ timezone: "America/New_York" });
    await saveRouting(ctx, { routes: [{ event: "bill_due", channelIds: (await listRoutes(ctx, {}))[0].channelIds }], quietHours: { start: "22:00", end: "07:00" } });

    // 03:00Z Jan 2 = 22:00 EST Jan 1 -> quiet until 07:00 EST Jan 2 = 12:00Z.
    await emit(db, ctx.householdId, { type: "bill_due", title: "a", body: "" }, new Date("2030-01-02T03:00:00Z"));
    // 09:00Z Jan 2 = 04:00 EST -> still quiet, ends the same local day 12:00Z.
    await emit(db, ctx.householdId, { type: "bill_due", title: "b", body: "" }, new Date("2030-01-02T09:00:00Z"));
    // 15:00Z Jan 2 = 10:00 EST -> not quiet, sends now.
    const day = new Date("2030-01-02T15:00:00Z");
    await emit(db, ctx.householdId, { type: "bill_due", title: "c", body: "" }, day);

    const rows = (await listDeliveries(ctx, { limit: 10 })).map((r) => [r.title, r.nextAttemptAt?.toISOString()]);
    expect(Object.fromEntries(rows)).toEqual({
      a: "2030-01-02T12:00:00.000Z",
      b: "2030-01-02T12:00:00.000Z",
      c: "2030-01-02T15:00:00.000Z",
    });
  });

  it("start equal to end means no quiet hours; same-day windows work", async () => {
    const { ctx } = await setup();
    const ids = (await listRoutes(ctx, {}))[0].channelIds;
    await saveRouting(ctx, { routes: [{ event: "bill_due", channelIds: ids }], quietHours: { start: "09:00", end: "09:00" } });
    const t = new Date("2030-05-05T09:30:00Z");
    await emit(db, ctx.householdId, { type: "bill_due", title: "x", body: "" }, t);
    await saveRouting(ctx, { routes: [{ event: "bill_due", channelIds: ids }], quietHours: { start: "09:00", end: "17:00" } });
    await emit(db, ctx.householdId, { type: "bill_due", title: "y", body: "" }, t);
    const m = Object.fromEntries((await listDeliveries(ctx, { limit: 10 })).map((r) => [r.title, r.nextAttemptAt?.toISOString()]));
    expect(m.x).toBe(t.toISOString());
    expect(m.y).toBe("2030-05-05T17:00:00.000Z");
  });
});

describe("in-app inbox and dedupe", () => {
  it("always creates an in-app notification, even with no routes", async () => {
    const u = await makeUser();
    const r = await emit(db, u.ctx.householdId, { type: "backup_failed", title: "Backup failed", body: "disk full", url: "/settings/backups" });
    expect(r).toMatchObject({ deduped: false, deliveries: 0 });
    const inbox = await listNotifications(u.ctx, { limit: 20, unreadOnly: false });
    expect(inbox.unreadCount).toBe(1);
    expect(inbox.items[0]).toMatchObject({ title: "Backup failed", link: "/settings/backups", readAt: null });

    await markRead(u.ctx, { id: inbox.items[0].id });
    expect((await listNotifications(u.ctx, { limit: 20, unreadOnly: false })).unreadCount).toBe(0);

    await emit(db, u.ctx.householdId, { type: "anomaly", title: "1", body: "" });
    await emit(db, u.ctx.householdId, { type: "anomaly", title: "2", body: "" });
    expect((await listNotifications(u.ctx, { limit: 20, unreadOnly: true })).items).toHaveLength(2);
    expect(await markAllRead(u.ctx, {})).toEqual({ count: 2 });
    expect((await listNotifications(u.ctx, { limit: 20, unreadOnly: false })).unreadCount).toBe(0);
  });

  it("dedupes by key within a household day, not across days or events", async () => {
    const u = await makeUser();
    const h = u.ctx.householdId;
    const day1 = new Date("2030-06-10T10:00:00Z");
    const a = await emit(db, h, { type: "bill_due", title: "t", body: "", dedupeKey: "bill:1" }, day1);
    const b = await emit(db, h, { type: "bill_due", title: "t", body: "", dedupeKey: "bill:1" }, new Date("2030-06-10T20:00:00Z"));
    expect(b).toMatchObject({ deduped: true, id: a.id });

    const other = await emit(db, h, { type: "bill_due", title: "t", body: "", dedupeKey: "bill:2" }, day1);
    expect(other.deduped).toBe(false);
    const diffEvent = await emit(db, h, { type: "bill_overdue", title: "t", body: "", dedupeKey: "bill:1" }, day1);
    expect(diffEvent.deduped).toBe(false);
    const next = await emit(db, h, { type: "bill_due", title: "t", body: "", dedupeKey: "bill:1" }, new Date("2030-06-11T10:00:00Z"));
    expect(next.deduped).toBe(false);

    const rows = await db.select().from(notification).where(eq(notification.householdId, h));
    expect(rows).toHaveLength(4);
  });

  it("a deduped emit queues no extra deliveries", async () => {
    const { ctx } = await setup();
    const t = new Date("2030-06-10T10:00:00Z");
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "", dedupeKey: "k" }, t);
    await emit(db, ctx.householdId, { type: "bill_due", title: "t", body: "", dedupeKey: "k" }, t);
    expect(await deliveriesOf(ctx.householdId)).toHaveLength(1);
  });
});

describe("tenant isolation", () => {
  it("household B cannot see or touch household A's channels, routes, notifications or deliveries", async () => {
    const a = await setup();
    const b = await makeUser();

    expect(await listChannels(b.ctx, {})).toEqual([]);
    await expect(updateChannel(b.ctx, { id: a.ch.id, name: "mine now" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteChannel(b.ctx, { id: a.ch.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(testChannel(b.ctx, { id: a.ch.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setRoute(b.ctx, { event: "bill_due", channelIds: [a.ch.id] })).rejects.toBeInstanceOf(NotFoundError);
    expect(callsTo(a.url)).toHaveLength(0);

    const [still] = await db.select().from(notificationChannel).where(eq(notificationChannel.id, a.ch.id));
    expect(still.name).toBe("Hook");
    expect(still.deletedAt).toBeNull();

    // A's emit does not reach B, and B's emit does not trigger A's channel.
    const na = await emit(db, a.ctx.householdId, { type: "bill_due", title: "A only", body: "" });
    await emit(db, b.ctx.householdId, { type: "bill_due", title: "B only", body: "" });
    expect((await listNotifications(b.ctx, { limit: 20, unreadOnly: false })).items.map((i) => i.title)).toEqual(["B only"]);
    expect((await listNotifications(a.ctx, { limit: 20, unreadOnly: false })).items.map((i) => i.title)).toEqual(["A only"]);
    expect(await deliveriesOf(b.ctx.householdId)).toHaveLength(0);
    expect(await listDeliveries(b.ctx, { limit: 50 })).toEqual([]);
    expect(await listRoutes(b.ctx, {})).toEqual([]);

    await expect(markRead(b.ctx, { id: na.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await markAllRead(b.ctx, {})).toEqual({ count: 1 });
    const [aRow] = await db.select().from(notification).where(and(eq(notification.id, na.id)));
    expect(aRow.readAt).toBeNull();

    // Dedupe keys are per household.
    const ka = await emit(db, a.ctx.householdId, { type: "anomaly", title: "k", body: "", dedupeKey: "shared" });
    const kb = await emit(db, b.ctx.householdId, { type: "anomaly", title: "k", body: "", dedupeKey: "shared" });
    expect(ka.deduped).toBe(false);
    expect(kb.deduped).toBe(false);
  });
});
