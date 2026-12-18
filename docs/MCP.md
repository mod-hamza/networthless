# MCP server (PRD 9.9)

Net Worthless exposes the in-app agent's tools to MCP clients over Streamable HTTP.

- Endpoint: `POST /api/mcp` (stateless; GET and DELETE answer 405).
- Auth: `Authorization: Bearer nw_...` (an API token, see below).
- Master switch off: every request gets HTTP 403 ("Agent is off").
- Bad or missing token: 401. Over 60 requests per minute per token: 429 with `Retry-After` (in-memory, per process).

## Make a token

1. Open Settings > Security > API tokens and confirm your password (step-up).
2. Create a token. Pick scopes (`*` for everything, or narrow ones such as `transaction.read`, `account.read`, `budget.read`). Optionally set an expiry and an IP allowlist.
3. Copy the `nw_...` value now. It is shown once.

A token can only narrow what the agent permission matrix allows (Settings > Agent). It never gets owner or admin power.

## Claude Desktop

Native HTTP (recent Claude Desktop builds, Settings > Connectors or `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "net-worthless": {
      "type": "http",
      "url": "https://YOUR-HOST/api/mcp",
      "headers": { "Authorization": "Bearer nw_YOUR_TOKEN" }
    }
  }
}
```

Through `mcp-remote` (works with any build that only speaks stdio):

```json
{
  "mcpServers": {
    "net-worthless": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://YOUR-HOST/api/mcp", "--header", "Authorization:${NW_AUTH}"],
      "env": { "NW_AUTH": "Bearer nw_YOUR_TOKEN" }
    }
  }
}
```

Use HTTPS. Plain HTTP is fine only on localhost.

## What it exposes

Tools: the same `TOOL_REGISTRY` as the in-app agent, filtered by token scopes, the permission matrix (denied actions are not listed) and your role (viewers get no write tools). Write tools require a `rationale` string.

Resources (JSON):

| URI | Content |
| --- | --- |
| `networthless://accounts` | Accounts the agent may see |
| `networthless://budget/current` | Status of each budget for the current period |
| `networthless://transactions/recent` | Latest 25 transactions |

Accounts with `agent_visible = false`, and their transactions, never appear in tools or resources.

## Approvals

If the matrix says `ask` (the default for creates and updates) the tool call is not executed. The result says "Approval pending" and includes the approval id. A person approves or rejects it in the web UI (Agent > Approvals) or, for non-bulk approvals, from a linked Telegram chat. The client should tell the user and not retry.

## Logging

Every tool call and resource read creates an `agent_run` with `source = mcp` (visible in Agent Activity), with an `agent_tool_call` row. Writes record change sets, so they can be rolled back from Agent Activity.
