import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, agentToolCall, pendingApproval, type AgentSource } from "@/db/schema/agent";
import { matrixKey, scopeAllows } from "../agent/matrix";
import { dropRunState, ensureRunState } from "../agent/run-state";
import { loadPolicy } from "../agent/store";
import { bound, redact, TOOL_REGISTRY, wrapResult, type ToolEntry } from "../agent/tools";
import type { Context } from "../context";
import { AppError, ValidationError } from "../errors";
import { ApprovalRequiredError, type AgentExt } from "../permissions";

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/** Agent-side context for a run: user identity from a token or a linked chat. Scopes (when present) only narrow. */
export type AgentBase = Context & { scopes?: string[]; tokenId?: string };

export type ToolOutcome = { text: string; isError: boolean; approvalId?: string };

/** Tools this token may see: scope allows the action, the matrix does not deny it, and the role can write when needed. */
export async function visibleTools(base: AgentBase): Promise<ToolEntry[]> {
  const policy = await loadPolicy(base.householdId);
  const writer = base.role !== "viewer";
  return TOOL_REGISTRY.filter(
    (t) => scopeAllows(base.scopes ?? ["*"], t.action) && policy.permissionMatrix[matrixKey(t.action)] !== "deny" && (!t.write || writer),
  );
}

function agentCtx(base: AgentBase, runId: string, extra: Partial<AgentExt> = {}): Context & AgentExt {
  return { ...base, actor: "agent", runId, ...extra };
}

async function startRun(base: AgentBase, prompt: string, source: AgentSource) {
  const [run] = await db
    .insert(agentRun)
    .values({ householdId: base.householdId, userId: base.userId, source, prompt: prompt.slice(0, 2000) })
    .returning({ id: agentRun.id });
  ensureRunState(run.id);
  return run.id;
}

async function finishRun(
  runId: string,
  status: "completed" | "failed" | "awaiting_approval",
  extra: { answer?: string; error?: string; changeSetId?: string } = {},
) {
  dropRunState(runId);
  await db
    .update(agentRun)
    .set({
      status,
      finalAnswer: extra.answer?.slice(0, 2000) ?? null,
      error: extra.error ?? null,
      changeSetId: extra.changeSetId ?? null,
      finishedAt: status === "awaiting_approval" ? null : new Date(),
    })
    .where(eq(agentRun.id, runId));
}

async function insertCall(row: {
  runId: string;
  householdId: string;
  tool: string;
  input: unknown;
  output?: unknown;
  isWrite: boolean;
  rationale?: string | null;
  error?: string | null;
}): Promise<string> {
  const [r] = await db
    .insert(agentToolCall)
    .values({
      runId: row.runId,
      householdId: row.householdId,
      sequence: 1,
      tool: row.tool,
      input: redact(row.input) as object,
      output: (row.output ?? null) as object | null,
      isWrite: row.isWrite,
      rationale: row.rationale ?? null,
      error: row.error ?? null,
    })
    .returning({ id: agentToolCall.id });
  return r.id;
}

/** Execute one tool call (MCP or Telegram) through the same permission path as the in-app agent. Every call is logged as an agent_run with source mcp. */
export async function runLoggedTool(base: AgentBase, name: string, args: unknown, source: AgentSource = "mcp"): Promise<ToolOutcome> {
  const entry = TOOL_REGISTRY.find((t) => t.name === name);
  const raw = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const { rationale, ...input } = raw;
  const runId = await startRun(base, `${source} tool ${name} ${JSON.stringify(redact(input))}`, source);
  const { householdId } = base;
  const why = entry?.write && typeof rationale === "string" ? rationale.trim() : null;

  const fail = async (message: string, write = false): Promise<ToolOutcome> => {
    await insertCall({ runId, householdId, tool: name, input, isWrite: write, rationale: why, error: message });
    await finishRun(runId, "failed", { error: message });
    return { text: message, isError: true };
  };

  if (!entry) return fail("Unknown tool");
  if (entry.write && (!why || why.length < 3)) return fail("rationale is required for changes", true);
  const parsed = entry.schema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid input", entry.write);

  const mine: string[] = [];
  const ctx = agentCtx(base, runId, { rationale: why ?? undefined, onChangeSet: (id) => mine.push(id) });
  try {
    const out = wrapResult(entry, await entry.run(ctx, input));
    await insertCall({ runId, householdId, tool: name, input, output: { data: out, changeSetIds: mine }, isWrite: entry.write, rationale: why });
    await finishRun(runId, "completed", { answer: JSON.stringify(out), changeSetId: mine[0] });
    return { text: JSON.stringify(out), isError: false };
  } catch (e) {
    if (e instanceof ApprovalRequiredError) {
      let current: unknown = null;
      if (entry.snapshot) {
        try {
          current = bound(await entry.snapshot(agentCtx(base, runId), input));
        } catch {
          current = null;
        }
      }
      const summary = `${source === "mcp" ? "MCP client" : "Telegram"} wants to: ${name.replace(/([A-Z])/g, " $1").toLowerCase().trim()}${
        e.reason === "bulk" ? ` (exceeds the bulk limit of ${e.details?.limit ?? "?"})` : ""
      }`;
      const toolCallId = await insertCall({ runId, householdId, tool: name, input, isWrite: entry.write, rationale: why, error: "awaiting approval" });
      const [ap] = await db
        .insert(pendingApproval)
        .values({
          householdId,
          runId,
          toolCallId,
          action: e.action,
          summary,
          payload: { tool: name, input, rationale: why, reason: e.reason, details: e.details ?? null, preview: { proposed: redact(input), current } },
          expiresAt: new Date(Date.now() + APPROVAL_TTL_MS),
        })
        .returning({ id: pendingApproval.id });
      await finishRun(runId, "awaiting_approval", { answer: `Approval ${ap.id} pending` });
      return {
        text: `Not executed. Approval pending: a person must approve this in the Net Worthless web UI (Agent > Approvals), approval id ${ap.id}. Do not retry.`,
        isError: false,
        approvalId: ap.id,
      };
    }
    return fail(e instanceof AppError ? e.message : "Tool failed", entry.write);
  }
}

/** Run a logged read (resources). */
export async function withMcpRun<T>(base: AgentBase, label: string, fn: (ctx: Context & AgentExt) => Promise<T>): Promise<T> {
  const runId = await startRun(base, `MCP resource ${label}`, "mcp");
  try {
    const out = await fn(agentCtx(base, runId));
    await insertCall({ runId, householdId: base.householdId, tool: label, input: {}, output: { ok: true }, isWrite: false });
    await finishRun(runId, "completed");
    return out;
  } catch (e) {
    const message = e instanceof AppError ? e.message : "Read failed";
    await insertCall({ runId, householdId: base.householdId, tool: label, input: {}, isWrite: false, error: message });
    await finishRun(runId, "failed", { error: message });
    throw e instanceof AppError ? e : new ValidationError(message);
  }
}

export const runMcpTool = (base: AgentBase, name: string, args: unknown) => runLoggedTool(base, name, args, "mcp");
