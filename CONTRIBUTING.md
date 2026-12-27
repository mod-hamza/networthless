# Contributing

Bug reports and pull requests are welcome. For anything large, open an issue first.

## Setup

You need Node 22, pnpm and Docker.

```sh
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm dev
```

## Before you open a pull request

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm test:int && pnpm build
```

Read [docs/CONVENTIONS.md](docs/CONVENTIONS.md). The rules that matter most: every query is scoped to a household, money is never a float, and business logic lives in services.

Contributions are accepted under the [AGPL-3.0](LICENSE).
