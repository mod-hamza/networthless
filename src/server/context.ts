import type { Actor } from "@/db/schema/audit";
import type { Role } from "@/db/schema/identity";

export type Context = {
  userId: string;
  householdId: string;
  role: Role;
  actor: "user" | "agent" | "system";
};

export type { Actor, Role };

/** Roles allowed to write. Viewer is read-only. */
export const WRITE_ROLES: readonly Role[] = ["owner", "admin", "member"];
