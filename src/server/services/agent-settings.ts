import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { agentSettings, llmProviderConfig, pendingApproval, PERMISSION_ACTIONS, PERMISSION_LEVELS } from "@/db/schema/agent";
import { apiToken } from "@/db/schema/identity";
import { hasTestModel } from "../ai/llm";
import { ACTION_TYPES, DEFAULT_MATRIX } from "../agent/matrix";
import { toPolicy } from "../agent/store";
import { requireStepUp } from "../auth/step-up";
import type { Context } from "../context";
import { ForbiddenError, ValidationError } from "../errors";
import { defineService } from "../service";
import { revokeAllTokens } from "./api-tokens";

export { ACTION_TYPES, DEFAULT_MATRIX };

function requireOwnerUser(ctx: Context) {
  if (ctx.actor !== "user") throw new ForbiddenError("Only a signed-in person can change agent settings");
  if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError("Only owners and admins can change agent settings");
}

const matrixInput = z.partialRecord(z.enum(PERMISSION_ACTIONS), z.enum(PERMISSION_LEVELS));

export const getAgentSettings = defineService({
  name: "agentSettings.get",
  action: "agent_settings.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    if (ctx.actor === "agent") throw new ForbiddenError("Not allowed");
    const [row] = await tx.select().from(agentSettings).where(eq(agentSettings.householdId, ctx.householdId));
    return { ...toPolicy(row), actionTypes: [...ACTION_TYPES], defaults: DEFAULT_MATRIX };
  },
});

export const updateAgentSettings = defineService({
  name: "agentSettings.update",
  action: "agent_settings.update",
  write: true,
  input: z.object({
    masterEnabled: z.boolean().optional(),
    nlEntryEnabled: z.boolean().optional(),
    permissionMatrix: matrixInput.optional(),
    bulkLimit: z.number().int().min(1).max(500).optional(),
    monthlyCapCents: z.number().int().min(0).max(10_000_000).optional(),
    warnPercent: z.number().int().min(1).max(100).optional(),
    untrustedConfirm: z.boolean().optional(),
    approvalExpiryMinutes: z.number().int().min(1).max(10_080).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    requireOwnerUser(ctx);
    requireStepUp(ctx);
    if (input.masterEnabled === true && !hasTestModel()) {
      const [p] = await tx
        .select({ id: llmProviderConfig.id })
        .from(llmProviderConfig)
        .where(and(eq(llmProviderConfig.householdId, ctx.householdId), eq(llmProviderConfig.purpose, "agent"), eq(llmProviderConfig.enabled, true)));
      if (!p) throw new ValidationError("Configure an LLM provider for the agent first");
    }
    const [before] = await tx.select().from(agentSettings).where(eq(agentSettings.householdId, ctx.householdId));
    const { permissionMatrix, ...rest } = input;
    const patch: Partial<typeof agentSettings.$inferInsert> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (permissionMatrix) patch.permissionMatrix = { ...(before?.permissionMatrix ?? {}), ...permissionMatrix };
    if (before) {
      const [after] = await tx.update(agentSettings).set(patch).where(and(eq(agentSettings.id, before.id), eq(agentSettings.householdId, ctx.householdId))).returning();
      await record("agent_settings", after.id, "update", before, after);
      return toPolicy(after);
    }
    const [after] = await tx.insert(agentSettings).values({ householdId: ctx.householdId, ...patch }).returning();
    await record("agent_settings", after.id, "create", null, after);
    return toPolicy(after);
  },
});

/** "Revoke all agent access": master off, every API token in the household revoked, pending approvals rejected. */
export const killSwitch = defineService({
  name: "agentSettings.killSwitch",
  action: "agent_settings.update",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx, { record }) {
    requireOwnerUser(ctx);
    const [before] = await tx.select().from(agentSettings).where(eq(agentSettings.householdId, ctx.householdId));
    if (before) {
      const [after] = await tx.update(agentSettings).set({ masterEnabled: false }).where(and(eq(agentSettings.id, before.id), eq(agentSettings.householdId, ctx.householdId))).returning();
      await record("agent_settings", after.id, "update", before, after);
    } else {
      const [after] = await tx.insert(agentSettings).values({ householdId: ctx.householdId, masterEnabled: false }).returning();
      await record("agent_settings", after.id, "create", null, after);
    }
    const mine = await revokeAllTokens(ctx, {});
    const others = await tx
      .update(apiToken)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(apiToken.householdId, ctx.householdId), isNull(apiToken.revokedAt)))
      .returning({ id: apiToken.id });
    const rejected = await tx
      .update(pendingApproval)
      .set({ status: "rejected", decidedBy: ctx.userId, decidedAt: new Date() })
      .where(and(eq(pendingApproval.householdId, ctx.householdId), eq(pendingApproval.status, "pending")))
      .returning({ id: pendingApproval.id });
    return { masterEnabled: false, tokensRevoked: mine.revoked + others.length, approvalsRejected: rejected.length };
  },
});
