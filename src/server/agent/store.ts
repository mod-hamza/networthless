import { and, eq, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "@/db";
import { agentSettings, pendingApproval } from "@/db/schema/agent";
import { ConflictError } from "../errors";
import { resolveMatrix, type Matrix } from "./matrix";

export type AgentPolicy = {
  masterEnabled: boolean;
  nlEntryEnabled: boolean;
  permissionMatrix: Matrix;
  bulkLimit: number;
  monthlyCapCents: number;
  warnPercent: number;
  untrustedConfirm: boolean;
  approvalExpiryMinutes: number;
};

export function toPolicy(row: typeof agentSettings.$inferSelect | undefined | null): AgentPolicy {
  return {
    masterEnabled: row?.masterEnabled ?? false,
    nlEntryEnabled: row?.nlEntryEnabled ?? false,
    permissionMatrix: resolveMatrix(row?.permissionMatrix),
    bulkLimit: row?.bulkLimit ?? 20,
    monthlyCapCents: row?.monthlyCapCents ?? 1000,
    warnPercent: row?.warnPercent ?? 80,
    untrustedConfirm: row?.untrustedConfirm ?? true,
    approvalExpiryMinutes: row?.approvalExpiryMinutes ?? 60,
  };
}

/** Effective agent policy for a household (defaults when no row exists: master off). */
export async function loadPolicy(householdId: string, d: Db | Tx = db): Promise<AgentPolicy> {
  const [row] = await d.select().from(agentSettings).where(eq(agentSettings.householdId, householdId));
  return toPolicy(row);
}

/** An approved, unconsumed approval for exactly this action. */
export async function validateApproval(householdId: string, approvalId: string, action: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pendingApproval.id })
    .from(pendingApproval)
    .where(
      and(
        eq(pendingApproval.id, approvalId),
        eq(pendingApproval.householdId, householdId),
        eq(pendingApproval.status, "approved"),
        eq(pendingApproval.action, action),
        sql`${pendingApproval.payload}->>'consumedAt' is null`,
      ),
    );
  return !!row;
}

/** Single use: marks the approval consumed inside the executing transaction. A second use rolls that transaction back. */
export async function consumeApproval(tx: Tx, householdId: string, approvalId: string): Promise<void> {
  const rows = await tx
    .update(pendingApproval)
    .set({ payload: sql`${pendingApproval.payload} || jsonb_build_object('consumedAt', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))` })
    .where(
      and(
        eq(pendingApproval.id, approvalId),
        eq(pendingApproval.householdId, householdId),
        eq(pendingApproval.status, "approved"),
        sql`${pendingApproval.payload}->>'consumedAt' is null`,
      ),
    )
    .returning({ id: pendingApproval.id });
  if (rows.length === 0) throw new ConflictError("Approval already used");
}
