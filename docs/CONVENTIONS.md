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
