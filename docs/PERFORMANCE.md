# Performance

Harness: `pnpm tsx scripts/seed-perf.ts` (add `--measure` to reuse the data). It drops and recreates
`networthless_perf` on :5433, seeds one household with 100,000 transactions (+ splits) over 10 years,
10 accounts, 400 payees and the starter categories, then times the services directly.
Numbers are the median of 5 warm runs on a dev laptop with local Postgres 16 in Docker.

Targets: list filters < 300 ms, dashboard loaders total < 1.5 s.

| Loader | Median ms |
| --- | --- |
| spendingByCategory (month) | 16 |
| spendingByCategory (12 months) | 102 |
| incomeVsExpenses (12 months) | 80 |
| getAccountBalances | 73 |
| netWorth | 72 |
| Dashboard total | 343 |
| listTransactions: first page / 1 month / account / payee | 74 / 25 / 33 / 26 |
| listTransactions: category / amount range / sort by amount | 89 / 71 / 183 |
| listTransactions: text search (20% of rows match) | 274 |
| listTransactions: offset 50000 | 276 |

Result: all targets met with the existing indexes, so no performance migration was added.
Text search and deep offsets are the closest to the limit; prefer cursor paging over offset for deep pages.
