# Architecture

```
UI   REST routes   Agent tools   MCP server   Telegram bot   Jobs
  \______\______________|_____________|______________|______/
                     Service layer
       (business logic, validation, permissions, one transaction)
                          |
                   Drizzle  ->  PostgreSQL
```

Every surface is a thin adapter over the same service functions, so the agent can only do what a service permits, under the same permission checks. See [CONVENTIONS](CONVENTIONS.md).

## Choices

- **Money** is integer minor units plus an ISO 4217 code. Never floats. The base currency is fixed after the first transaction.
- **Tenancy:** every business row belongs to a household, and every query filters on it.
- **Auth** is custom session auth (Argon2id, TOTP, lockout, step-up), for tight control over the household and actor context.
- **Jobs** run in Postgres through pg-boss. There is no Redis.
- **AI is bring-your-own-key.** No default provider; the agent stays off until one is configured.
- **Approvals** can be given in the web app or a linked Telegram chat. Bulk-limit overrides are web only.
- **Retention:** trash is purged after 30 days and agent logs after 180 days. Both are configurable.
- **Project spending** counts toward category budgets unless the project excludes it.

## Out of scope

Bank sync, statement import, receipt line items, automatic asset prices, cost basis, passkeys and SSO, translations, email notifications, native apps.

## Known limitations

- Soft-deleted tags keep their transaction links; readers filter `tag.deleted_at`.
- APR is stored as a percentage; the engines take basis points, so convert at the boundary.
- A recurring rule holds one weekday or month day, not a list.
- Saved reports share a single dashboard widget.
- Client code reads currency decimals from `src/db/currencies.ts`; a currency added only to the database shows 2 decimals.
