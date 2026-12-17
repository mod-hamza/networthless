/** JSON-safe shapes shared by the agent UI (dates are ISO strings). */
export type ApprovalPreview = { proposed?: unknown; current?: unknown };
export type ApprovalPayload = {
  tool?: string;
  input?: unknown;
  rationale?: string | null;
  reason?: string;
  details?: { count?: number; limit?: number } | null;
  preview?: ApprovalPreview;
  executionError?: string;
};
export type ApprovalCardData = {
  id: string;
  summary: string;
  action?: string;
  expiresAt?: string | null;
  payload?: ApprovalPayload;
};
export type ApprovalRowData = ApprovalCardData & {
  runId: string;
  prompt: string;
  source: string;
  createdAt: string;
};
export type RunRowData = {
  id: string;
  source: string;
  prompt: string;
  status: string;
  finalAnswer: string | null;
  error: string | null;
  model: string | null;
  createdAt: string;
  finishedAt: string | null;
};
export type ToolCallData = {
  id: string;
  sequence: number;
  tool: string;
  input: unknown;
  output: unknown;
  isWrite: boolean;
  rationale: string | null;
  error: string | null;
};
export type ChangeRecordData = {
  id: string;
  changeSetId: string;
  entity: string;
  entityId: string;
  op: string;
  before: unknown;
  after: unknown;
};
export type ChangeSetData = { id: string; createdAt: string; records: ChangeRecordData[] };
export type RunDetailData = {
  run: RunRowData;
  toolCalls: ToolCallData[];
  approvals: { id: string; status: string; summary: string }[];
  changeSets: ChangeSetData[];
};
export type ConflictData = { recordId: string; entity: string; entityId: string; changedAt: string; changedBy: string };
export type RollbackOutcome = { applied: boolean; conflicts: ConflictData[]; restored: number; skipped: number };

export type ChatTurn = { role: "user" | "assistant"; content: string };

/** SSE events from POST /api/agent/chat. */
export type ChatEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; tool: string; label: string }
  | { type: "tool_result"; id: string; ok: boolean }
  | { type: "approval"; approval: ApprovalCardData }
  | { type: "summaries"; items: { tool: string; label: string }[] }
  | { type: "done"; runId: string; status: string; answer: string }
  | { type: "error"; message: string };
