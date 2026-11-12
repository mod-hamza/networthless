import { boolean, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_helpers";
import { bytea, householdId } from "./_cols";
import { changeSet } from "./audit";
import { user } from "./identity";

export const PERMISSION_LEVELS = ["deny", "ask", "allow"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
export const PERMISSION_ACTIONS = [
  "read",
  "transaction.create",
  "transaction.update",
  "transaction.delete",
  "transaction.bulk",
  "budget.write",
  "category.write",
  "rule.write",
  "goal.write",
  "recurring.write",
  "account.write",
  "settings.write",
  "notification.write",
  "provider.write",
] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export const agentSettings = pgTable(
  "agent_settings",
  {
    id: id(),
    householdId: householdId(),
    masterEnabled: boolean("master_enabled").notNull().default(false),
    nlEntryEnabled: boolean("nl_entry_enabled").notNull().default(false),
    permissionMatrix: jsonb("permission_matrix").$type<Partial<Record<PermissionAction, PermissionLevel>>>().notNull().default({}),
    bulkLimit: integer("bulk_limit").notNull().default(20),
    monthlyCapCents: integer("monthly_cap_cents").notNull().default(1000),
    warnPercent: integer("warn_percent").notNull().default(80),
    untrustedConfirm: boolean("untrusted_confirm").notNull().default(true),
    approvalExpiryMinutes: integer("approval_expiry_minutes").notNull().default(60),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("agent_settings_household_uq").on(t.householdId)],
);

export const AGENT_SOURCES = ["web", "telegram", "mcp", "voice"] as const;
export type AgentSource = (typeof AGENT_SOURCES)[number];
export const AGENT_RUN_STATUSES = ["running", "completed", "failed", "awaiting_approval", "cancelled"] as const;

export const agentRun = pgTable(
  "agent_run",
  {
    id: id(),
    householdId: householdId(),
    userId: uuid("user_id").references(() => user.id),
    source: text("source", { enum: AGENT_SOURCES }).notNull(),
    prompt: text("prompt").notNull(),
    model: text("model"),
    status: text("status", { enum: AGENT_RUN_STATUSES }).notNull().default("running"),
    finalAnswer: text("final_answer"),
    error: text("error"),
    changeSetId: uuid("change_set_id").references(() => changeSet.id),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costMicros: integer("cost_micros").notNull().default(0),
    /** True once untrusted content (payee, notes, OCR) was read in this run. */
    sawUntrusted: boolean("saw_untrusted").notNull().default(false),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_run_household_created_idx").on(t.householdId, t.createdAt),
    index("agent_run_change_set_idx").on(t.changeSetId),
  ],
);

export const agentToolCall = pgTable(
  "agent_tool_call",
  {
    id: id(),
    householdId: householdId(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id),
    sequence: integer("sequence").notNull(),
    tool: text("tool").notNull(),
    /** Secrets redacted before storage. */
    input: jsonb("input"),
    output: jsonb("output"),
    isWrite: boolean("is_write").notNull().default(false),
    /** Model-provided rationale for writes. */
    rationale: text("rationale"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("agent_tool_call_run_idx").on(t.runId, t.sequence), index("agent_tool_call_household_idx").on(t.householdId, t.createdAt)],
);

export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "expired"] as const;

export const pendingApproval = pgTable(
  "pending_approval",
  {
    id: id(),
    householdId: householdId(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id),
    toolCallId: uuid("tool_call_id").references(() => agentToolCall.id),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    /** Proposed call + diff preview. */
    payload: jsonb("payload").notNull().default({}),
    status: text("status", { enum: APPROVAL_STATUSES }).notNull().default("pending"),
    decidedBy: uuid("decided_by").references(() => user.id),
    decidedVia: text("decided_via", { enum: ["web", "telegram"] }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("pending_approval_household_status_idx").on(t.householdId, t.status, t.expiresAt),
    index("pending_approval_run_idx").on(t.runId),
  ],
);

export const telegramLink = pgTable(
  "telegram_link",
  {
    id: id(),
    householdId: householdId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    chatId: text("chat_id").notNull(),
    username: text("username"),
    /** sha256 of the one-time link code until confirmed. */
    linkCodeHash: text("link_code_hash"),
    linkedAt: timestamp("linked_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("telegram_link_chat_uq").on(t.chatId),
    index("telegram_link_household_idx").on(t.householdId),
  ],
);

export const LLM_PURPOSES = ["agent", "categorization", "ocr"] as const;
export type LlmPurpose = (typeof LLM_PURPOSES)[number];
export const LLM_KINDS = ["anthropic", "openai", "google", "openrouter", "openai_compatible"] as const;
export type LlmKind = (typeof LLM_KINDS)[number];

export const llmProviderConfig = pgTable(
  "llm_provider_config",
  {
    id: id(),
    householdId: householdId(),
    purpose: text("purpose", { enum: LLM_PURPOSES }).notNull(),
    kind: text("kind", { enum: LLM_KINDS }).notNull(),
    model: text("model").notNull(),
    baseUrl: text("base_url"),
    /** Encrypted API key. Write-only for UI and agent. */
    encryptedApiKey: bytea("encrypted_api_key"),
    enabled: boolean("enabled").notNull().default(true),
    /** Allow sending financial data to this provider (data-egress setting). */
    allowEgress: boolean("allow_egress").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("llm_provider_config_household_purpose_uq").on(t.householdId, t.purpose)],
);

export const PROVIDER_PURPOSES = ["ocr", "stt", "fx"] as const;
export type ProviderPurpose = (typeof PROVIDER_PURPOSES)[number];

/** Non-LLM providers: OCR engine, speech-to-text, FX rates source. */
export const providerConfig = pgTable(
  "provider_config",
  {
    id: id(),
    householdId: householdId(),
    purpose: text("purpose", { enum: PROVIDER_PURPOSES }).notNull(),
    kind: text("kind").notNull(),
    encryptedConfig: bytea("encrypted_config"),
    model: text("model"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("provider_config_household_purpose_uq").on(t.householdId, t.purpose)],
);

/** Monthly LLM spend, one row per household and month ("YYYY-MM"). */
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: id(),
    householdId: householdId(),
    month: text("month").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costCents: numeric("cost_cents", { precision: 14, scale: 4 }).notNull().default("0"),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("llm_usage_household_month_uq").on(t.householdId, t.month)],
);
