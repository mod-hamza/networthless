import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { agentRun, agentSettings, pendingApproval } from "@/db/schema/agent";
import { transaction } from "@/db/schema/transactions";
import { toAgentCtx } from "@/server/agent/runtime";
import { runLoggedTool } from "@/server/mcp/exec";
import { createLinkCode, listLinks, resolveChat, unlink } from "@/server/services/telegram-link";
import { handleCallback, handleText, NOT_LINKED, type TgCallback, type TgMessage } from "@/server/telegram/handlers";
import { parseQuickAdd } from "@/server/telegram/parse";
import { nudgeAllowed } from "@/server/telegram/send";

let chatSeq = 0;
const newChat = () => String(900_000_000 + ++chatSeq * 7 + Math.floor(Math.random() * 1000));

function fakeMsg(chatId: string, text: string, chatType = "private") {
  const replies: { text: string; buttons?: unknown }[] = [];
  const m: TgMessage = {
    chatId,
    chatType,
    username: "tester",
    text,
    reply: async (t, buttons) => {
      replies.push({ text: t, buttons });
    },
  };
  return { m, replies };
}

function fakeCb(chatId: string, data: string, chatType = "private") {
  const out: { answers: string[]; finished: string[] } = { answers: [], finished: [] };
  const cb: TgCallback = {
    chatId,
    chatType,
    data,
    answer: async (t) => {
      out.answers.push(t);
    },
    finish: async (t) => {
      out.finished.push(t);
    },
  };
  return { cb, out };
}

async function setup() {
  const u = await makeUser();
  await db.insert(agentSettings).values({ householdId: u.ctx.householdId, masterEnabled: true });
  const [acct] = await db.insert(account).values({ householdId: u.ctx.householdId, name: "Checking", type: "bank", currency: "USD" }).returning();
  return { ...u, acct };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function link(ctx: Setup["ctx"]) {
  const chatId = newChat();
  const { code } = await createLinkCode(ctx, {});
  const { m, replies } = fakeMsg(chatId, `/start ${code}`);
  await handleText(m);
  return { chatId, replies, code };
}

describe("telegram linking", () => {
  it("links a private chat with a valid code, once", async () => {
    const { ctx } = await setup();
    const { chatId, replies, code } = await link(ctx);
    expect(replies[0]!.text).toMatch(/^Linked/);
    expect((await resolveChat(chatId))?.ctx.householdId).toBe(ctx.householdId);
    expect(await listLinks(ctx, {})).toHaveLength(1);
    const again = fakeMsg(newChat(), code);
    await handleText(again.m);
    expect(again.replies[0]!.text).toBe(NOT_LINKED);
  });

  it("a bare 6-digit code also links", async () => {
    const { ctx } = await setup();
    const { code } = await createLinkCode(ctx, {});
    const { m, replies } = fakeMsg(newChat(), code);
    await handleText(m);
    expect(replies[0]!.text).toMatch(/^Linked/);
  });

  it("ignores groups and gives unknown chats nothing useful", async () => {
    const { ctx } = await setup();
    const { code } = await createLinkCode(ctx, {});
    const group = fakeMsg(newChat(), `/start ${code}`, "group");
    await handleText(group.m);
    expect(group.replies).toHaveLength(0);
    const stranger = fakeMsg(newChat(), "/balance");
    await handleText(stranger.m);
    expect(stranger.replies.map((r) => r.text)).toEqual([NOT_LINKED]);
    const free = fakeMsg(newChat(), "how much money do I have?");
    await handleText(free.m);
    expect(free.replies.map((r) => r.text)).toEqual([NOT_LINKED]);
  });

  it("wrong code does not link", async () => {
    const { ctx } = await setup();
    await createLinkCode(ctx, {});
    const { m, replies } = fakeMsg(newChat(), "/start 000000");
    await handleText(m);
    expect(replies[0]!.text).toBe(NOT_LINKED);
  });

  it("unlink revokes the chat", async () => {
    const { ctx } = await setup();
    const { chatId } = await link(ctx);
    const [l] = await listLinks(ctx, {});
    await unlink(ctx, { id: l!.id });
    expect(await resolveChat(chatId)).toBeNull();
    expect(await listLinks(ctx, {})).toHaveLength(0);
  });

  it("master off answers 'Agent is off.'", async () => {
    const { ctx } = await setup();
    const { chatId } = await link(ctx);
    await db.update(agentSettings).set({ masterEnabled: false }).where(eq(agentSettings.householdId, ctx.householdId));
    const { m, replies } = fakeMsg(chatId, "/balance");
    await handleText(m);
    expect(replies[0]!.text).toBe("Agent is off.");
  });
});

describe("telegram commands", () => {
  it("/balance shows only agent-visible accounts", async () => {
    const { ctx } = await setup();
    await db.insert(account).values({ householdId: ctx.householdId, name: "Hidden Vault", type: "bank", currency: "USD", agentVisible: false });
    const { chatId } = await link(ctx);
    const { m, replies } = fakeMsg(chatId, "/balance");
    await handleText(m);
    expect(replies[0]!.text).toContain("Checking");
    expect(replies[0]!.text).not.toContain("Hidden Vault");
  });

  it("/add with NL off parses deterministically and asks for approval", async () => {
    const { ctx, acct } = await setup();
    const { chatId } = await link(ctx);
    const { m, replies } = fakeMsg(chatId, "/add 12.50 coffee @Blue_Bottle yesterday");
    await handleText(m);
    expect(replies.find((r) => r.buttons)).toBeTruthy();
    const pending = await db.select().from(pendingApproval).where(eq(pendingApproval.householdId, ctx.householdId));
    expect(pending).toHaveLength(1);
    const runs = await db.select().from(agentRun).where(eq(agentRun.householdId, ctx.householdId));
    expect(runs[0]!.source).toBe("telegram");
    const { cb, out } = fakeCb(chatId, `ap:a:${pending[0]!.id}`);
    await handleCallback(cb);
    expect(out.answers[0]).toMatch(/Approved/);
    const txs = await db.select().from(transaction).where(eq(transaction.accountId, acct.id));
    expect(txs).toHaveLength(1);
    expect(txs[0]!.amount).toBe(-1250n);
  });
});

describe("telegram approvals", () => {
  async function pendingFor(ctx: Setup["ctx"], acctId: string) {
    const out = await runLoggedTool(toAgentCtx(ctx), "createTransaction", { accountId: acctId, date: "2026-01-03", amount: -700, rationale: "test" }, "telegram");
    expect(out.approvalId).toBeTruthy();
    return out.approvalId!;
  }

  it("rejects an approval callback from another household", async () => {
    const a = await setup();
    const b = await setup();
    const { chatId: chatA } = await link(a.ctx);
    const { chatId: chatB } = await link(b.ctx);
    const id = await pendingFor(a.ctx, a.acct.id);
    const attack = fakeCb(chatB, `ap:a:${id}`);
    await handleCallback(attack.cb);
    expect(attack.out.answers[0]).toMatch(/not found/i);
    await handleCallback(fakeCb(chatB, `ap:r:${id}`).cb);
    const [row] = await db.select().from(pendingApproval).where(eq(pendingApproval.id, id));
    expect(row!.status).toBe("pending");
    expect(await db.select().from(transaction).where(eq(transaction.householdId, a.ctx.householdId))).toHaveLength(0);
    await handleCallback(fakeCb(chatA, `ap:r:${id}`).cb);
    const [after] = await db.select().from(pendingApproval).where(eq(pendingApproval.id, id));
    expect(after!.status).toBe("rejected");
    expect(after!.decidedVia).toBe("telegram");
  });

  it("unlinked and group callbacks do nothing", async () => {
    const a = await setup();
    const id = await pendingFor(a.ctx, a.acct.id);
    const stranger = fakeCb(newChat(), `ap:a:${id}`);
    await handleCallback(stranger.cb);
    expect(stranger.out.answers).toEqual([NOT_LINKED]);
    const { chatId } = await link(a.ctx);
    const group = fakeCb(chatId, `ap:a:${id}`, "group");
    await handleCallback(group.cb);
    expect(group.out.answers).toHaveLength(0);
    const [row] = await db.select().from(pendingApproval).where(eq(pendingApproval.id, id));
    expect(row!.status).toBe("pending");
  });

  it("bulk-limit approvals stay web-only", async () => {
    const a = await setup();
    const { chatId } = await link(a.ctx);
    const [run] = await db.insert(agentRun).values({ householdId: a.ctx.householdId, userId: a.ctx.userId, source: "telegram", prompt: "bulk" }).returning();
    const [ap] = await db
      .insert(pendingApproval)
      .values({
        householdId: a.ctx.householdId,
        runId: run!.id,
        action: "transaction.bulk",
        summary: "Bulk change",
        payload: { tool: "bulkUpdate", input: {}, reason: "bulk" },
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    const { cb, out } = fakeCb(chatId, `ap:a:${ap!.id}`);
    await handleCallback(cb);
    expect(out.answers[0]).toMatch(/web UI/);
    const [row] = await db.select().from(pendingApproval).where(eq(pendingApproval.id, ap!.id));
    expect(row!.status).toBe("pending");
  });
});

describe("telegram helpers", () => {
  it("parses quick-add text", () => {
    expect(parseQuickAdd("12.50 coffee @Blue_Bottle #treat yesterday", "2026-03-10")).toMatchObject({
      amount: "12.50",
      payee: "Blue Bottle",
      tags: ["treat"],
      date: "2026-03-09",
      income: false,
      note: "coffee",
    });
    expect(parseQuickAdd("$8 lunch", "2026-03-10")).toMatchObject({ amount: "8", currency: "USD", payee: "lunch" });
    expect(parseQuickAdd("AED 40 taxi 2026-01-05", "2026-03-10")).toMatchObject({ amount: "40", currency: "AED", date: "2026-01-05" });
    expect(parseQuickAdd("+1,200 income salary", "2026-03-10")).toMatchObject({ amount: "1200", income: true });
    expect(parseQuickAdd("coffee", "2026-03-10")).toBeNull();
  });

  it("rate-limits nudges", () => {
    const hh = `hh-${Math.random()}`;
    const t = Date.now();
    expect(nudgeAllowed(hh, t)).toBe(true);
    expect(nudgeAllowed(hh, t + 60_000)).toBe(false);
    expect(nudgeAllowed(hh, t + 11 * 60_000)).toBe(true);
    expect(nudgeAllowed(hh, t + 22 * 60_000)).toBe(true);
    expect(nudgeAllowed(hh, t + 33 * 60_000)).toBe(false);
  });
});
