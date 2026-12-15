import { PERMISSION_ACTIONS, type PermissionAction, type PermissionLevel } from "@/db/schema/agent";

/** Action types of the permission matrix (PRD 9.3). */
export const ACTION_TYPES = PERMISSION_ACTIONS;
export type { PermissionAction, PermissionLevel };

export type Matrix = Record<PermissionAction, PermissionLevel>;

export const DEFAULT_MATRIX: Matrix = {
  read: "allow",
  "transaction.create": "ask",
  "transaction.update": "ask",
  "transaction.delete": "deny",
  "transaction.bulk": "deny",
  "budget.write": "ask",
  "category.write": "ask",
  "rule.write": "ask",
  "goal.write": "ask",
  "recurring.write": "ask",
  "account.write": "ask",
  "settings.write": "deny",
  "notification.write": "deny",
  "provider.write": "deny",
};

/** Entities whose reads still count as settings access (secrets, sessions, backups, the agent's own config). */
const SENSITIVE_READ = new Set(["api_token", "apiToken", "backup", "totp", "session", "export", "agent_settings", "agent_run", "agent_approval", "provider"]);

const ENTITY_KEY: Record<string, PermissionAction> = {
  budget: "budget.write",
  category: "category.write",
  tag: "category.write",
  payee: "category.write",
  contact: "category.write",
  project: "category.write",
  template: "category.write",
  savedView: "category.write",
  reportDefinition: "category.write",
  duplicate: "category.write",
  rule: "rule.write",
  goal: "goal.write",
  scenario: "goal.write",
  debtPlan: "goal.write",
  recurring: "recurring.write",
  bill: "recurring.write",
  subscription: "recurring.write",
  installment: "recurring.write",
  income: "recurring.write",
  account: "account.write",
  holding: "account.write",
  loan: "account.write",
  networth: "account.write",
  fx_rate: "account.write",
  sharedExpense: "transaction.update",
  settlement: "transaction.update",
  attachment: "transaction.update",
  notification: "notification.write",
  notification_channel: "notification.write",
  notification_route: "notification.write",
  notification_delivery: "notification.write",
  anomaly: "notification.write",
  provider: "provider.write",
};

/** Map a service action string (`entity.verb`) to a permission matrix key. Unknown actions map to the strictest bucket. */
export function matrixKey(action: string): PermissionAction {
  if (action === "read") return "read";
  const i = action.indexOf(".");
  if (i < 0) return "settings.write";
  const entity = action.slice(0, i);
  const verb = action.slice(i + 1);
  if (entity === "provider") return "provider.write";
  if (entity === "transaction") {
    if (verb === "read") return "read";
    if (verb === "create" || verb === "update" || verb === "delete" || verb === "bulk") return `transaction.${verb}`;
    return "transaction.update";
  }
  if (verb === "read") return SENSITIVE_READ.has(entity) ? "settings.write" : "read";
  return ENTITY_KEY[entity] ?? "settings.write";
}

/** Delete or bulk operations: confirmed when untrusted content was read in the same run. */
export function isDestructiveAction(action: string): boolean {
  const verb = action.slice(action.indexOf(".") + 1);
  return verb === "delete" || verb === "bulk" || verb === "revoke";
}

/** Token scopes only narrow: `*`, `entity.*`, an exact action, or the matrix key. */
export function scopeAllows(scopes: readonly string[], action: string): boolean {
  const key = matrixKey(action);
  const entity = action.slice(0, action.indexOf("."));
  return scopes.some((s) => s === "*" || s === action || s === key || (s.endsWith(".*") && s.slice(0, -2) === entity) || (s === "read" && key === "read"));
}

export function resolveMatrix(stored: Partial<Record<string, PermissionLevel>> | null | undefined): Matrix {
  const out = { ...DEFAULT_MATRIX };
  for (const k of ACTION_TYPES) {
    const v = stored?.[k];
    if (v === "deny" || v === "ask" || v === "allow") out[k] = v;
  }
  return out;
}
