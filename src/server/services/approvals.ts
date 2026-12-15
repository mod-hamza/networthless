import { and, asc, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, pendingApproval } from "@/db/schema/agent";
import { approveApproval, rejectApproval, type ApproveResult } from "../agent/runtime";
import type { Context } from "../context";
import { ForbiddenError } from "../errors";

/** Pending approvals for the household, oldest first. Expired ones are flipped to `expired` first. User only. */
export async function listPending(ctx: Context) {
  if (ctx.actor !== "user") throw new ForbiddenError("Only a person can see approvals");
  await db
    .update(pendingApproval)
    .set({ status: "expired" })
    .where(and(eq(pendingApproval.householdId, ctx.householdId), eq(pendingApproval.status, "pending"), lt(pendingApproval.expiresAt, new Date())));
  return db
    .select({
      id: pendingApproval.id,
      runId: pendingApproval.runId,
      action: pendingApproval.action,
      summary: pendingApproval.summary,
      payload: pendingApproval.payload,
      expiresAt: pendingApproval.expiresAt,
      createdAt: pendingApproval.createdAt,
      prompt: agentRun.prompt,
      source: agentRun.source,
    })
    .from(pendingApproval)
    .innerJoin(agentRun, eq(agentRun.id, pendingApproval.runId))
    .where(and(eq(pendingApproval.householdId, ctx.householdId), eq(pendingApproval.status, "pending"), sql`${pendingApproval.expiresAt} > now()`))
    .orderBy(asc(pendingApproval.createdAt));
}

/** Approve and execute. User only; the call runs as the agent actor with this approval attached. */
export function approve(ctx: Context, approvalId: string, via: "web" | "telegram" = "web"): Promise<ApproveResult> {
  return approveApproval(ctx, approvalId, via);
}

export function reject(ctx: Context, approvalId: string, via: "web" | "telegram" = "web"): Promise<void> {
  return rejectApproval(ctx, approvalId, via);
}
