# Conventions (follow exactly)

## Layout
- `src/db/schema/<domain>.ts` tables; re-export in `src/db/schema/index.ts`. Helpers in `_helpers.ts` (`id()`, `createdAt()`, `updatedAt()`, `deletedAt()`).
- `src/server/services/<domain>.ts` business logic. `src/server/service.ts` = `defineService`. Errors: `src/server/errors.ts`.
- `src/app/(app)/<route>/page.tsx` pages (server components). Client bits in `*-form.tsx` / `"use client"` files.
- `src/app/api/<route>/route.ts` REST adapters (only when needed). Tests in `tests/unit`, `tests/integration`.

## Add a domain (e.g. `account`), in this order
1. **Schema** `src/db/schema/account.ts`: `pgTable("account", { id: id(), householdId: uuid("household_id").notNull().references(() => household.id), ..., createdAt: createdAt(), updatedAt: updatedAt(), deletedAt: deletedAt() }, (t) => [index("account_household_idx").on(t.householdId)])`. Export from `schema/index.ts`. Then `pnpm db:generate` and commit the new `drizzle/*.sql` (never edit applied migrations).
2. **Service** `src/server/services/account.ts`, one `defineService` per operation:
   ```ts
   export const createAccount = defineService({
     name: "account.create", action: "account.create", write: true,
     input: z.object({ name: z.string().trim().min(1).max(80) }),
     async handler(ctx, input, tx, { record }) {
       const [row] = await tx.insert(account).values({ householdId: ctx.householdId, ...input }).returning();
       await record("account", row.id, "create", null, row);
       return row;
     },
   });
   ```
   Call as `createAccount(ctx, rawInput)`. Reads use `write: false`.
3. **Adapter**: server action (`"use server"` file next to the page) or route handler. Get `ctx` with `await getContext()` from `@/server/auth/session`. Catch `AppError` (has `.code`, `.status`, `.message`) and return `{ error: e.message }`. Never put logic in adapters.
4. **Page** under `src/app/(app)/<route>/page.tsx`; add the link to `NAV_ITEMS` in `src/components/nav.tsx`.
5. **Tests**: unit for pure logic; integration test in `tests/integration/<domain>.test.ts` that includes a tenant-isolation case (household A ctx cannot read/update/delete household B row) using `makeUser()` from `./helpers`.

## Hard rules
- EVERY query in a service filters `eq(table.householdId, ctx.householdId)`. Soft-deletable tables also `isNull(table.deletedAt)`. Update/delete `where` includes household_id too.
- Write services call `record(entity, id, op, before, after)` once per mutated row (op: create|update|delete|restore). Soft delete = `update` deletedAt + `record(..., "delete", before, after)`.
- Never import `db` in pages/components/adapters for business data; go through a service. Pre-auth flows (login/register) are the only non-`defineService` exceptions.
- Permission action strings: `<entity>.<verb>` (`transaction.create`). `checkPermission` in `src/server/permissions.ts` is the single hook (agent denied until Phase 5).
- Roles: viewer cannot call `write: true` services (enforced by `defineService`). Owner/admin-only operations check `ctx.role` inside the handler and throw `ForbiddenError`.
- Throw typed errors only (`NotFoundError`, `ForbiddenError`, `ValidationError`, `ConflictError`, `RateLimitedError`). Cross-tenant ids look like `NotFoundError`, never `ForbiddenError`.
- Zod 4 (`import { z } from "zod"`): `z.uuid()`, `z.email()`. Validate all input in the service `input` schema.

## Naming
- Tables/columns snake_case in SQL, camelCase in Drizzle. Table names singular. Index names `<table>_<cols>_idx`, unique `<table>_<cols>_uq`.
- Service export: `<verb><Entity>` (`createAccount`); `name`/`action`: `"entity.verb"`. Files kebab-case for components, domain name for services.
- Enums: text column with `{ enum: [...] }` and exported const array (see `ROLES`).

## Money
- Store `bigint` minor units (`bigint("amount", { mode: "bigint" })`) + `currency` text code. Signed: negative = outflow. NEVER float/number for money.
- Use `src/lib/money.ts`: `toMinor`, `fromMinor`, `convert(minor, fromDecimals, toDecimals, rate)`, `format`. Rounding is half-even. Decimals come from the `currency` table.
- Render amounts only through `<Money minor currency decimals />` (`src/components/money.tsx`); it honors privacy mode. Pass bigint to the client as a string.
- Business money tables also store `amount_base`, `fx_rate`, `fx_rate_date`, `fx_rate_source` (PRD 4.2).

## Dates and time
- Calendar dates (transaction date) = `date("...", { mode: "string" })`, "YYYY-MM-DD", no zone. Timestamps = `timestamptz` UTC.
- Period math only via `src/lib/dates.ts` (`todayInTz`, `periodRange`, `periodDates`) with `household.timezone` and `household.firstDayOfWeek`. Never use `new Date().getMonth()` etc.

## UI
- Tailwind 4 + shadcn components in `src/components/ui`. Accent = emerald via `primary`. Use semantic tokens (`bg-background`, `text-muted-foreground`), no hard-coded colors. Mobile first; bottom nav on `<md`.
- Copy: lightly dry and self-deprecating on empty states and headers; plain and neutral on errors and anything involving money.

## Run
- Dev DB: `docker compose -f docker-compose.dev.yml up -d` (Postgres on host port 5433; creates `networthless` and `networthless_test`). Copy `.env.example` to `.env`.
- `pnpm db:migrate` (migrate + seed currencies), `pnpm dev`, `pnpm cli unlock|reset-password <email>`.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (unit), `pnpm test:int` (integration; drops and re-migrates `networthless_test` each run), `pnpm build`.
- Gate before finishing any task: typecheck + lint + test + test:int + build all pass.
- Production: `docker compose up -d --build` (app runs migrations on start, behind `pg_advisory_lock`).

## Tables (all in `src/db/schema/`, all re-exported from `index.ts`; migrations 0001 + 0002 pre-create everything)
- Helpers: `_helpers.ts` (id/createdAt/updatedAt/deletedAt), `_cols.ts` (`householdId()`, `minor(name)` bigint money, `bytea` encrypted blob, `FX_SOURCES`).
- `identity.ts`: user, household (+trash_retention_days 30, agent_log_retention_days 180), household_member, session, login_attempt, api_token. `money.ts`: currency, fx_rate. `audit.ts`: change_set, change_record.
- `accounts.ts`: account (loan/card detail, agent_visible, include_in_net_worth).
- `categorization.ts`: category, tag, payee, payee_alias, rule, categorization_feedback, duplicate_candidate, anomaly_alert.
- `shared.ts`: contact, project (exclude_from_budgets), shared_expense, shared_expense_share, settlement.
- `transactions.ts`: transaction, transaction_split, transaction_tag. Trigram GIN indexes (payee.name, transaction.raw_payee, transaction.notes) live in custom migration 0002.
- `budgets.ts`: budget, budget_category, budget_allocation, budget_move, budget_period_snapshot.
- `recurring.ts`: recurring_template, recurring_occurrence, bill, subscription, subscription_price, installment_plan, installment_payment.
- `income.ts`: income_source, allocation_rule (targets jsonb).
- `planning.ts`: goal, goal_contribution, holding, price_point, asset_value, scenario, debt_plan, account_balance_snapshot.
- `notifications.ts`: notification, notification_channel, notification_route, notification_delivery.
- `reporting.ts`: saved_view, report_definition, dashboard_layout, user_preference, transaction_template, custom_field_definition.
- `agent.ts`: agent_settings, agent_run, agent_tool_call, pending_approval, telegram_link, llm_provider_config (agent|categorization|ocr), provider_config (ocr|stt|fx), llm_usage.
- `ops.ts`: backup_run, attachment, totp_secret, recovery_code, job_log.
- Notes: bigint defaults use sql`0` (drizzle-kit cannot serialize 0n). Circular FKs are plain uuid without FK: transaction.recurring_occurrence_id, transaction.attachment_id, attachment.transaction_id, shared_expense.transaction_id, settlement.transaction_id, account.loan_funding_account_id. Enum const arrays are exported next to each table.
