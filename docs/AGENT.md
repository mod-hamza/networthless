# Agent (PRD 9)

## Architecture
- `src/server/agent/tools.ts`: curated `TOOL_REGISTRY`. Each tool wraps a `defineService` export (zod input becomes the tool schema; writes add a required `rationale`). Output is bounded (lists cut to 50, strings to 500 chars) and secret-looking keys are redacted. Tools whose output holds user-controlled text are `untrusted: true`: result is `{untrusted: true, data}` and the run is flagged `sawUntrusted`.
- `src/server/agent/runtime.ts`: `runAgent({ctx, prompt, source, history, onEvent})`. Creates `agent_run`, streams via `chatWithTools`, executes every tool as actor `agent` with `ctx.runId`, logs `agent_tool_call` rows. `ApprovalRequiredError` becomes a `pending_approval` (24h, payload = tool, input, rationale, diff preview) and the model is told "awaiting approval". `approveApproval` / `rejectApproval` decide atomically (pending -> approved once) and run the stored call with `ctx.approvalId`.
- `src/server/agent/{matrix,store,run-state}.ts`: matrix defaults and mapping, settings and approval queries, per-run counters (process local).
- Services: `agent-settings.ts` (get/update with owner/admin + step-up, `killSwitch`), `approvals.ts` (`listPending`, `approve`, `reject`, user only), `agent-activity.ts` (`listRuns`, `getRun`, `rollbackChangeSet`, `rollbackRecord`, `purgeAgentLogs`).

## Enforcement (service layer, never the prompt)
`defineService` calls `checkPermission(ctx, action)`: user/system pass. Agent: master off -> Forbidden "Agent disabled"; token `ctx.scopes` can only narrow; matrix `deny` -> Forbidden; `ask` -> `ApprovalRequiredError` unless `ctx.approvalId` is an approved, unconsumed approval for that exact action (consumed in the same transaction as the write). Then `defineService` adds: per-run entity count over `bulk_limit` -> approval (reason `bulk`); delete/bulk after an untrusted read with `untrusted_confirm` on -> approval (reason `untrusted`). An approved call skips both.

## Permission mapping (`matrixKey`)
- `*.read` -> `read` (except api_token, backup, totp, session, export, agent_* -> `settings.write`).
- `transaction.{create,update,delete,bulk}` as is; `transaction.restore` -> `transaction.update`.
- budget -> `budget.write`; category/tag/payee/template/project/contact -> `category.write`; rule -> `rule.write`; goal/scenario/debtPlan -> `goal.write`; recurring/bill/subscription/installment/income -> `recurring.write`; account/holding/loan/networth -> `account.write`; notification*/anomaly -> `notification.write`; provider -> `provider.write`.
- Unknown actions -> `settings.write` (deny by default).
- Defaults: read allow; creates/updates ask; transaction.delete, transaction.bulk, settings, notification, provider deny.

## Rollback
Writes by the agent record `change_record` before/after snapshots. `agent_run`/`change_set` have no link column, so a run's change sets are listed in its tool call output (`changeSetIds`) and `agent_run.change_set_id` (first). Rollback restores `before` (create -> soft delete, delete -> restore, update -> restore fields), refuses on conflict (a later change_record by another change set) unless `force`, and writes its own change set as actor `user`.

## Add a tool
1. Export the service with `defineService` (agent-visible data must filter on `ctx.actor === "agent"` hidden accounts).
2. Add `fromService("name", service, "description", {untrusted, snapshot})` to `TOOL_REGISTRY`.
3. Make sure its action string maps to the right key in `matrixKey`; add a test in `tests/integration/agent.test.ts`.
Never register tools that read or return secrets, tokens or provider keys.
