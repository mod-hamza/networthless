# Net Worthless

Net Worthless is a self-hosted budget tracker. It runs on your own server, keeps data in your own Postgres, and asks for nothing but a password. It tracks accounts and transactions, plans budgets and goals, and can hand routine work to an AI agent. The agent acts only within the permissions you set, and every change it makes can be rolled back.

## Features

- **Tracking:** accounts (including loans and cards), net worth, transactions with splits, tags, payees, receipts (OCR), shared expenses, trash with 30-day retention.
- **Budgeting:** monthly budgets by category, allocations and moves, recurring transactions, bills, subscriptions, installment plans, income sources.
- **Automation:** categorization rules, optional LLM categorization, duplicate detection, review queue, notifications by Telegram, Discord, ntfy, or webhook.
- **Planning:** goals with contributions, holdings and asset values, scenarios, debt payoff plans.
- **Reports:** saved reports, dashboard with custom layouts, full JSON export (versioned), transactions as CSV, PDF export (needs Chromium).
- **Agent:** bring-your-own-key assistant with a permission matrix (allow, ask, or deny per action), activity log with rollback, optional Telegram bot and MCP server.

## Quick start (Docker Compose)

Requirements: Docker with the Compose plugin, `openssl`, and `age` (for backups).

1. Copy the example file:

   ```sh
   cp .env.example .env
   ```

2. Generate the master key and set `MASTER_KEY` in `.env`:

   ```sh
   openssl rand -base64 32
   ```

   Keep a copy. Encrypted data cannot be read without it, and a restore needs the same value.

3. Create the backup key pair on your own computer, not the server:

   ```sh
   age-keygen -o networthless-backup-key.txt
   ```

   Set `BACKUP_AGE_RECIPIENT` to the printed public key (`age1...`). Keep the private key file off the server. The backup service will not start without the public key. See [docs/BACKUP.md](docs/BACKUP.md).

4. Set `POSTGRES_PASSWORD` in `.env` to a real value.

5. Start the stack:

   ```sh
   docker compose up -d --build
   ```

   The app runs migrations on start and serves on port 3000.

6. Open http://localhost:3000, go to Register, and create the first account. The onboarding wizard runs next: currency, region, accounts, budget, starter categories, AI providers, notifications.

## Reverse proxy and HTTPS

Use HTTPS in any setup beyond local testing:

- Voice features need a secure context.
- Set `COOKIE_SECURE=true` so session cookies carry the `Secure` flag.

If a proxy sits in front of the app:

- Set `TRUSTED_PROXIES` to the proxy's IP or CIDR. Without it the app ignores `X-Forwarded-For`, and per-IP login limits are off.
- Forward to port 3000 with the usual headers.
- Set `APP_URL` to the public address so links in notifications and Telegram replies work.

## Environment variables

Every variable the app, scripts, tests, and Compose files read. Empty or unset means the default applies.

| Name | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | none (dev example uses port 5433) | Postgres connection string. Compose sets it for the app. |
| `POSTGRES_PASSWORD` | empty (Compose falls back to `networthless`) | Password for the `db` container. Set it. |
| `TEST_DATABASE_URL` | `...localhost:5433/networthless_test` | Integration test database (`pnpm test:int`). |
| `DATABASE_URL_E2E` | built-in in `e2e/global-setup.ts` | Override for the Playwright test database. |
| `MASTER_KEY` | none (dev uses an insecure key with a warning; production refuses to start) | 32 random bytes, base64. Encrypts stored secrets at rest. Required. |
| `COOKIE_SECURE` | `false` | `true` adds the `Secure` flag to session cookies. Use with HTTPS. |
| `TRUSTED_PROXIES` | empty (header ignored) | Comma-separated proxy IPs or IPv4 CIDRs allowed to set `X-Forwarded-For`. |
| `ALLOW_REGISTRATION` | `true` | `false` closes registration once a user exists. |
| `APP_URL` | empty (relative links) | Public base URL for links in notifications and Telegram replies. |
| `NEXT_PUBLIC_APP_URL` | empty | Fallback for `APP_URL` in notifications. |
| `PORT` | `3000` | HTTP port. Also sets the PDF renderer's default URL. |
| `PDF_BASE_URL` | `http://127.0.0.1:$PORT` | Address the PDF renderer loads pages from. |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Playwright default (Docker sets `/usr/bin/chromium`) | Chromium binary for PDF export. Without it, PDF routes answer 501. |
| `ATTACHMENTS_DIR` | `./data/attachments` (Compose: `/data/attachments`) | Folder for receipts and attachments. |
| `ATTACHMENT_MAX_MB` | `10` | Largest accepted upload, in MB. |
| `JOBS_ENABLED` | `true` | `false` skips the in-process job runner (scheduled jobs, notifications). |
| `TELEGRAM_BOT_TOKEN` | empty (bot off) | Token from @BotFather. Starts the bot. Run one instance per token. |
| `TELEGRAM_ENABLED` | `true` | `false` keeps the token but does not start the bot. |
| `BACKUP_AGE_RECIPIENT` | none (backup service refuses to start) | age public key(s), comma-separated. Required for Compose backups. |
| `BACKUP_CRON` | `0 3 * * *` (UTC) | Backup schedule, 5-field cron. |
| `NODE_ENV`, `NEXT_RUNTIME`, `NEXT_OUTPUT`, `HOSTNAME`, `CI` | set by Node, Next, Docker, or CI | Set by the runtime or build, not by you. `NODE_ENV=production` makes `MASTER_KEY` mandatory. `CI` stops Playwright reusing a dev server. |

Compose passes only some of these to the app container. See the comment at the top of `.env.example`. To use another in Docker, add it under `app.environment` in `docker-compose.yml`.

## AI providers (BYOK)

There is no default LLM key. Bring your own.

1. Open **Settings > AI providers** (`/settings/providers`).
2. For each purpose (agent, categorization, OCR, speech to text), pick a provider and model:
   - Anthropic, OpenAI, Google Gemini, OpenRouter
   - Any OpenAI-compatible endpoint, such as Ollama, LM Studio, or vLLM (set the base URL)
3. Pick the **egress level** per purpose. It sets what leaves your server:
   - `minimal` (default): payee and a rough amount range.
   - `standard`: adds date and notes.
   - `full`: adds exact amount, currency, and raw bank text. Use only with models you trust, such as a local one.
4. Monthly spend cap: default $10, warning at 80%.

The agent stays off until a provider is configured. Stored provider keys are encrypted at rest.

## Telegram and MCP

- **Telegram bot:** set `TELEGRAM_BOT_TOKEN`, then link your chat under Settings > Telegram. See [docs/TELEGRAM.md](docs/TELEGRAM.md).
- **MCP server:** `POST /api/mcp` exposes agent tools to MCP clients, with an API token from Settings > Security. See [docs/MCP.md](docs/MCP.md).

## Backups and restore

The `backup` service runs `pg_dump` on a schedule, encrypts the dump and attachments with age, writes checksums, and keeps 7 daily, 4 weekly, and 6 monthly backups. Copy backups off the server regularly. Restore steps are in [docs/BACKUP.md](docs/BACKUP.md).

## Admin CLI

The image ships a bundled copy of `scripts/cli.ts`. Run it inside the app container:

```sh
docker compose exec app node dist-migrate/cli.mjs unlock you@example.com
docker compose exec app node dist-migrate/cli.mjs reset-password you@example.com
```

From a checkout, `pnpm cli unlock you@example.com` does the same against `DATABASE_URL`.

- `unlock` clears failed login attempts and the lockout.
- `reset-password` sets a new random password, prints it once, and revokes all sessions.

The Compose file does not publish the database port. Reach it through an SSH tunnel or a temporary port mapping.

## Development

Dev database (Postgres on host port 5433, creates `networthless` and `networthless_test`):

```sh
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm dev
```

| Script | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server on the host |
| `pnpm build` | Production build plus migrate bundle |
| `pnpm start` | Start a production build |
| `pnpm db:generate` | Generate a Drizzle migration from schema changes |
| `pnpm db:migrate` | Apply migrations and seed currencies |
| `pnpm cli <cmd> <email>` | Admin CLI |
| `pnpm typecheck` / `pnpm lint` | TypeScript check / ESLint |
| `pnpm test` | Unit tests (`tests/unit`) |
| `pnpm test:int` | Integration tests (`tests/integration`). Drops and re-migrates the test database. |
| `pnpm e2e` | Playwright end-to-end tests (`e2e/`) |

Before a task counts as done, `typecheck`, `lint`, `test`, `test:int`, and `build` must pass.

## Project layout

```
src/app/            Next.js routes: (app) pages, api/, login, register, onboarding, print
src/components/     UI kit and app components
src/db/             Drizzle schema (schema/<domain>.ts)
src/server/         services/ (business logic), agent/, ai/, telegram/, notify/, mcp/
drizzle/            SQL migrations
scripts/            cli.ts, dev-db-init.sql
backup/             Backup sidecar image (pg_dump, age, cron)
tests/, e2e/        Unit, integration, and Playwright tests
docs/               Project documentation
```

## Documentation

- [CONVENTIONS](docs/CONVENTIONS.md): adding a domain, tenancy, money, and date rules.
- [DECISIONS](docs/DECISIONS.md): provider, approvals, retention, and project spend choices.
- [UI](docs/UI.md): UI kit, motion, commands.
- [AGENT](docs/AGENT.md): agent architecture, permissions, rollback.
- [MCP](docs/MCP.md) and [TELEGRAM](docs/TELEGRAM.md): integrations.
- [BACKUP](docs/BACKUP.md): backups and restore.
- [EXPORT_SCHEMA](docs/EXPORT_SCHEMA.md): full JSON export, version 1.
- [FOLLOWUPS](docs/FOLLOWUPS.md): open items.
