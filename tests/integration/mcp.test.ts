import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PASSWORD, db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { agentRun, agentSettings, pendingApproval } from "@/db/schema/agent";
import { stepUp } from "@/server/auth/step-up";
import { handleMcpRequest } from "@/server/mcp/server";
import { resetMcpLimits } from "@/server/mcp/rate-limit";
import { createToken } from "@/server/services/api-tokens";
import { createTransaction } from "@/server/services/transactions";

beforeEach(() => resetMcpLimits());

async function setup(masterEnabled = true) {
  const u = await makeUser();
  await db.insert(agentSettings).values({ householdId: u.ctx.householdId, masterEnabled });
  const [visible] = await db.insert(account).values({ householdId: u.ctx.householdId, name: "Checking", type: "bank", currency: "USD" }).returning();
  const [hidden] = await db
    .insert(account)
    .values({ householdId: u.ctx.householdId, name: "Secret Stash", type: "bank", currency: "USD", agentVisible: false })
    .returning();
  await createTransaction(u.ctx, { accountId: visible.id, date: "2026-01-02", amount: -500, payeeName: "Cafe Visible" });
  await createTransaction(u.ctx, { accountId: hidden.id, date: "2026-01-02", amount: -900, payeeName: "Cafe Hidden" });
  await stepUp(u.ctx, { password: PASSWORD });
  const t = await createToken(u.ctx, { name: "mcp", scopes: ["*"] });
  return { ...u, visible, hidden, apiToken: t.token };
}

async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = await handleMcpRequest(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  let body: { result?: Record<string, unknown>; error?: { message: string } } = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body, text };
}

const toolText = (r: Awaited<ReturnType<typeof rpc>>) => (r.body.result?.content as { text: string }[] | undefined)?.[0]?.text ?? "";

describe("mcp endpoint", () => {
  it("rejects missing and bad tokens", async () => {
    expect((await rpc(null, "tools/list")).status).toBe(401);
    expect((await rpc("nw_nope", "tools/list")).status).toBe(401);
  });

  it("lists tools and calls a read tool", async () => {
    const { apiToken } = await setup();
    const list = await rpc(apiToken, "tools/list");
    expect(list.status).toBe(200);
    const names = (list.body.result?.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("listAccounts");
    expect(names).toContain("createTransaction");
    // matrix deny: transaction.delete is denied by default
    expect(names).not.toContain("deleteTransaction");
    const call = await rpc(apiToken, "tools/call", { name: "listAccounts", arguments: {} });
    expect(call.status).toBe(200);
    expect(toolText(call)).toContain("Checking");
  });

  it("hides agent-invisible accounts from tools and resources", async () => {
    const { apiToken } = await setup();
    const accounts = await rpc(apiToken, "tools/call", { name: "listAccounts", arguments: {} });
    expect(toolText(accounts)).not.toContain("Secret Stash");
    const txs = await rpc(apiToken, "tools/call", { name: "listTransactions", arguments: {} });
    expect(toolText(txs)).toContain("Cafe Visible");
    expect(toolText(txs)).not.toContain("Cafe Hidden");
    const res = await rpc(apiToken, "resources/read", { uri: "networthless://accounts" });
    expect(res.text).toContain("Checking");
    expect(res.text).not.toContain("Secret Stash");
    const recent = await rpc(apiToken, "resources/read", { uri: "networthless://transactions/recent" });
    expect(recent.text).not.toContain("Cafe Hidden");
    const listed = await rpc(apiToken, "resources/list");
    expect((listed.body.result?.resources as unknown[]).length).toBe(3);
  });

  it("master switch off returns 403", async () => {
    const { apiToken, ctx } = await setup();
    await db.update(agentSettings).set({ masterEnabled: false }).where(eq(agentSettings.householdId, ctx.householdId));
    const r = await rpc(apiToken, "tools/list");
    expect(r.status).toBe(403);
  });

  it("a write that needs approval returns pending and logs source mcp", async () => {
    const { apiToken, ctx, visible } = await setup();
    const call = await rpc(apiToken, "tools/call", {
      name: "createTransaction",
      arguments: { accountId: visible.id, date: "2026-01-03", amount: -1200, rationale: "Lunch" },
    });
    expect(call.status).toBe(200);
    expect(toolText(call)).toMatch(/Approval pending/);
    const pending = await db.select().from(pendingApproval).where(eq(pendingApproval.householdId, ctx.householdId));
    expect(pending).toHaveLength(1);
    expect(pending[0]!.status).toBe("pending");
    expect(toolText(call)).toContain(pending[0]!.id);
    const runs = await db.select().from(agentRun).where(eq(agentRun.householdId, ctx.householdId));
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.source === "mcp")).toBe(true);
  });

  it("writes without a rationale are refused", async () => {
    const { apiToken, visible } = await setup();
    const call = await rpc(apiToken, "tools/call", { name: "createTransaction", arguments: { accountId: visible.id, date: "2026-01-03", amount: -1 } });
    expect(call.body.result?.isError).toBe(true);
  });

  it("rate limits per token", async () => {
    const { apiToken } = await setup();
    let last = 200;
    for (let i = 0; i < 61; i++) last = (await rpc(apiToken, "tools/list")).status;
    expect(last).toBe(429);
  });
});
