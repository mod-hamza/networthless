import { z } from "zod";
import type { Context } from "../context";
import { ForbiddenError, UnauthenticatedError } from "../errors";
import { defineService } from "../service";
import { checkCredentials } from "../services/security";

export const STEP_UP_TTL_MS = 10 * 60 * 1000;

/**
 * The session table has no step_up_at column (no schema edits), so step-up lives in process memory,
 * keyed by session id. A restart or a second server instance asks the user to confirm again, which is safe.
 */
const g = globalThis as unknown as { __nwStepUp?: Map<string, number> };
const store = () => (g.__nwStepUp ??= new Map<string, number>());

type StepCtx = Context & { sessionId?: string };

export class StepUpRequiredError extends ForbiddenError {
  readonly reason = "step_up_required";
  constructor() {
    super("Confirm your password to continue");
    // AppError.code is typed to the base union; adapters match on this value.
    (this as { code: string }).code = "step_up_required";
  }
}

export function hasRecentStepUp(ctx: StepCtx, now = Date.now()): boolean {
  if (ctx.actor !== "user" || !ctx.sessionId) return false;
  const at = store().get(ctx.sessionId);
  return at !== undefined && now - at <= STEP_UP_TTL_MS && now >= at;
}

/** Throws ForbiddenError (code 'step_up_required') unless this session re-authenticated in the last 10 minutes. */
export function requireStepUp(ctx: StepCtx, now = Date.now()): void {
  if (!hasRecentStepUp(ctx, now)) throw new StepUpRequiredError();
}

export function clearStepUp(sessionId: string) {
  store().delete(sessionId);
}

export const stepUp = defineService({
  name: "auth.stepUp",
  action: "session.stepup",
  input: z.object({
    password: z.string().min(1).max(256),
    code: z.string().trim().max(32).optional(),
    recoveryCode: z.string().trim().max(32).optional(),
  }),
  write: false,
  async handler(ctx, input, tx) {
    const sessionId = (ctx as StepCtx).sessionId;
    if (!sessionId) throw new UnauthenticatedError("Step-up needs a signed-in session");
    await checkCredentials(tx, ctx.userId, input, { password: true, factor: "if-enabled" });
    const now = Date.now();
    const map = store();
    for (const [k, at] of map) if (now - at > STEP_UP_TTL_MS) map.delete(k);
    map.set(sessionId, now);
    return { until: new Date(now + STEP_UP_TTL_MS) };
  },
});

