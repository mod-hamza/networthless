# Export schema

Two exports are available from the app: a transactions CSV and a full household JSON. This file describes the JSON format, `schemaVersion` 1. A future version can read a v1 file, so the field names here must not change without a version bump.

## Endpoints

- `GET /api/export/full` returns `networthless-export-v1-YYYY-MM-DD.json`.
- `GET /api/export/transactions?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&accountIds=<uuid>,<uuid>` returns a CSV file. All three filters are optional.

Both require a signed-in session. Any household member can export, including viewers.

## What is excluded

- Soft-deleted rows (`deleted_at` set) are skipped.
- Demo rows (`is_demo = true`) are skipped in every table that has that column.
- Secrets and credentials are never read. The export reads only the tables listed below. This means no password hashes, session tokens, API token hashes, TOTP secrets, recovery codes, encrypted LLM or provider keys, notification channel configs, agent logs, attachment files, job logs, or backup run logs.
- Derived data is skipped (for example `budget_period_snapshot`, cached FX rates). It can be recomputed.

## Conventions

- Keys are camelCase, matching the app's field names.
- Money values are the stored minor-unit integers written as strings, so no precision is lost. `"-1250"` in a USD row means -12.50. Divide by 10 raised to the currency's decimals (from the `currency` table, 2 for USD, 0 for JPY).
- Timestamps are ISO 8601 UTC strings (`"2026-01-05T10:00:00.000Z"`).
- Calendar dates are `"YYYY-MM-DD"` strings with no time zone.
- IDs are UUIDv7 strings. Child rows reference their parent by ID.
- Children are included only when their parent is exported.

## Top level

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-11-02T12:00:00.000Z",
  "household": { ... },
  "accounts": [ ... ],
  "categories": [ ... ],
  "tags": [ ... ],
  "payees": [ ... ],
  "transactions": [ ... ],
  "budgets": [ ... ],
  "rules": [ ... ],
  "goals": [ ... ],
  "recurring": { "templates": [ ... ] }
}
```

## Sections

### household

One object with `name`, `baseCurrency`, `timezone`, `firstDayOfWeek`, `trashRetentionDays`, `agentLogRetentionDays`.

### accounts

Every column of `account` except `householdId`, `isDemo`, `deletedAt`. Includes loan and card fields, `includeInNetWorth`, `agentVisible`, and `loanFundingAccountId`.

### categories, tags, payees

Every column except `householdId` and `deletedAt`. A category has `parentId`. A payee has `defaultCategoryId`.

### transactions

Every column of `transaction` except `householdId`, `isDemo`, `deletedAt`. Two extra arrays:

- `splits`: each split row (`id`, `categoryId`, `amount`, `amountBase`, `note`, `projectId`, `excludeFromBudget`, timestamps). The splits sum to the transaction `amount`.
- `tagIds`: IDs from `tags`.

`attachmentId` is a reference only. The attachment file is in the backup's attachments archive, not in this JSON.

### budgets

Each budget with:

- `categories`: each `budget_category` row, with `allocations` (`budget_allocation` rows for that category).
- `moves`: `budget_move` rows for the budget, including reversed ones (`reversedAt`).

### rules

Each automation rule with `conditions` and `actions` as stored JSON. Rules are ordered by `position`.

### goals

Each goal with `contributions` (`goal_contribution` rows).

### recurring

`{ "templates": [ ... ] }`. Each template has `occurrences` (`recurring_occurrence` rows).

## Re-import (future)

Import is not in v1. A v1 importer should:

1. Check `schemaVersion === 1`.
2. Create rows in dependency order: household settings, accounts, categories, tags, payees, transactions with splits and tags, budgets with categories and allocations, moves, rules, goals with contributions, recurring templates with occurrences.
3. Map IDs. The exported IDs can be reused when the target database is empty.

## Example (abridged)

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-11-02T12:00:00.000Z",
  "household": { "name": "Home", "baseCurrency": "USD", "timezone": "UTC", "firstDayOfWeek": 1, "trashRetentionDays": 30, "agentLogRetentionDays": 180 },
  "accounts": [
    { "id": "0190...", "name": "Checking", "type": "bank", "currency": "USD", "openingBalance": "0", "archived": false, "includeInNetWorth": true, "agentVisible": true, "sortOrder": 0, "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z" }
  ],
  "transactions": [
    {
      "id": "0190...",
      "accountId": "0190...",
      "date": "2026-01-05",
      "amount": "-1250",
      "currency": "USD",
      "amountBase": "-1250",
      "type": "expense",
      "status": "cleared",
      "notes": null,
      "splits": [
        { "id": "0190...", "categoryId": "0190...", "amount": "-1250", "amountBase": "-1250" }
      ],
      "tagIds": []
    }
  ]
}
```

The example is abridged. Real output has every column listed above.
