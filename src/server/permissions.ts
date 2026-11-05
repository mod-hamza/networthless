import type { Context } from "./context";
import { ForbiddenError } from "./errors";

/**
 * Permission hook called by defineService before every handler.
 * Phase 0 stub: user and system actors are allowed (role is checked separately in defineService).
 * Agent actors are denied until the Phase 5 permission matrix replaces this.
 */
export function checkPermission(ctx: Context, action: string): void {
  if (ctx.actor === "agent") {
    throw new ForbiddenError(`Agent is not permitted to perform ${action}`);
  }
}
