import type { Context } from "./context";
import { ForbiddenError } from "./errors";
import { matrixKey, scopeAllows } from "./agent/matrix";
import { loadPolicy, validateApproval } from "./agent/store";

export { ACTION_TYPES, DEFAULT_MATRIX, isDestructiveAction, matrixKey } from "./agent/matrix";

/** Extra fields an agent Context may carry. Plain user/system contexts omit them. */
export type AgentExt = {
  /** API token scopes. Can only narrow the matrix. */
  scopes?: string[];
  tokenId?: string;
  /** agent_run id; enables per-run bulk counting and untrusted-read tracking. */
  runId?: string;
  /** Approved pending_approval that authorises exactly this call. */
  approvalId?: string;
  /** Model-provided reason for a write. */
  rationale?: string;
  /** Called with each change_set created by this call. */
  onChangeSet?: (id: string) => void;
};

export type ApprovalReason = "permission" | "bulk" | "untrusted";

/** Thrown when a call needs a human decision. The runtime turns it into a pending_approval. */
export class ApprovalRequiredError extends ForbiddenError {
  readonly reason: ApprovalReason;
  readonly action: string;
  readonly details?: { count?: number; limit?: number };
  constructor(action: string, reason: ApprovalReason, details?: { count?: number; limit?: number }) {
    super("Approval required");
    // AppError.code is typed to the base union; adapters match on this value.
    (this as { code: string }).code = "approval_required";
    this.name = "ApprovalRequiredError";
    this.action = action;
    this.reason = reason;
    this.details = details;
  }
}

/**
 * Permission hook called by defineService before every handler.
 * user/system pass (role is checked separately). Agent: master switch, token scopes (narrow only),
 * then the matrix: deny -> Forbidden, ask -> ApprovalRequiredError unless ctx.approvalId authorises this action.
 * Returns whether a valid approval for this action was presented (so bulk/untrusted hooks can skip).
 */
export async function checkPermission(ctx: Context, action: string): Promise<{ approved: boolean }> {
  if (ctx.actor !== "agent") return { approved: false };
  const ext = ctx as Context & AgentExt;
  const policy = await loadPolicy(ctx.householdId);
  if (!policy.masterEnabled) throw new ForbiddenError("Agent disabled");
  if (ext.scopes && !scopeAllows(ext.scopes, action)) {
    throw new ForbiddenError(`Token scope does not allow ${action}`);
  }
  const level = policy.permissionMatrix[matrixKey(action)];
  if (level === "deny") throw new ForbiddenError(`Agent is not permitted to perform ${action}`);
  const approved = !!ext.approvalId && (await validateApproval(ctx.householdId, ext.approvalId, action));
  if (level === "ask" && !approved) throw new ApprovalRequiredError(action, "permission");
  return { approved };
}
