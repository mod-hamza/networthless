import { z } from "zod";
import { getContextOrNull } from "@/server/auth/session";
import { runAgent, type AgentEvent } from "@/server/agent/runtime";
import { loadPolicy } from "@/server/agent/store";
import { AppError } from "@/server/errors";
import { getRun } from "@/server/services/agent-activity";
import { listPending } from "@/server/services/approvals";
import type { ApprovalPayload, ChatEvent } from "@/components/agent/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const body = z.object({
  message: z.string().trim().min(1).max(4000),
  source: z.enum(["web", "voice"]).default("web"),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
    .max(40)
    .default([]),
});

function humanize(name: string): string {
  return name.replace(/([A-Z])/g, " $1").toLowerCase().trim();
}

/** "Looked at 34 transactions" from a stored tool output, when the output holds a list. */
function summarize(tool: string, output: unknown): string {
  const data = (output as { data?: unknown } | null)?.data;
  const inner = (data as { data?: unknown } | null)?.data ?? data;
  let list: unknown[] | null = null;
  if (Array.isArray(inner)) list = inner;
  else if (inner && typeof inner === "object") {
    const arr = Object.values(inner as Record<string, unknown>).find(Array.isArray);
    if (Array.isArray(arr)) list = arr;
  }
  const noun = humanize(tool).replace(/^(list|get|find) /, "");
  return list ? `Looked at ${list.length} ${noun}` : `Checked ${noun}`;
}

export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Send a message of 1 to 4000 characters" }, { status: 400 });
  const policy = await loadPolicy(ctx.householdId);
  if (!policy.masterEnabled) return Response.json({ error: "Agent disabled" }, { status: 403 });
  const { message, source, history } = parsed.data;

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (e: ChatEvent) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          closed = true;
        }
      };
      req.signal.addEventListener("abort", () => {
        closed = true;
      });
      let seq = 0;
      const open: string[] = [];
      let queue: Promise<void> = Promise.resolve();
      const handle = async (e: AgentEvent) => {
        if (e.type === "text") send({ type: "text", delta: e.delta });
        else if (e.type === "tool_call") {
          const id = `t${++seq}`;
          open.push(id);
          send({ type: "tool_call", id, tool: e.tool, label: `Checking ${humanize(e.tool)}` });
        } else if (e.type === "tool_result") {
          const id = open.shift();
          if (id) send({ type: "tool_result", id, ok: e.ok });
        } else if (e.type === "approval") {
          const row = (await listPending(ctx).catch(() => [])).find((r) => r.id === e.approvalId);
          send({
            type: "approval",
            approval: {
              id: e.approvalId,
              summary: e.summary,
              action: row?.action,
              expiresAt: row?.expiresAt ? new Date(row.expiresAt).toISOString() : null,
              payload: row?.payload as ApprovalPayload | undefined,
            },
          });
        }
      };
      try {
        const result = await runAgent({
          ctx,
          prompt: message,
          source,
          history,
          onEvent: (e) => {
            queue = queue.then(() => handle(e)).catch(() => undefined);
          },
        });
        await queue;
        try {
          const detail = await getRun(ctx, { id: result.runId });
          send({
            type: "summaries",
            items: detail.toolCalls.filter((t) => !t.isWrite && !t.error).map((t) => ({ tool: t.tool, label: summarize(t.tool, t.output) })),
          });
        } catch {
          // Summaries are cosmetic.
        }
        if (result.error) send({ type: "error", message: "The agent hit an error. Try again." });
        send({ type: "done", runId: result.runId, status: result.status, answer: result.answer });
      } catch (e) {
        send({ type: "error", message: e instanceof AppError ? e.message : "The agent failed. Try again." });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
