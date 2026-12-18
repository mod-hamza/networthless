# Telegram bot (PRD 9.8)

Long polling with grammY. No webhook, no public URL needed.

## Environment

| Variable | Meaning |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token from @BotFather. The bot starts only when this is set. Also used by the Telegram notification channel and by `sendTelegram`. |
| `TELEGRAM_ENABLED` | Set to `false` to keep the token but not start the bot (for example on a second instance). |
| `APP_URL` | Optional public base URL (for example `https://money.example.com`). Used for links in replies, such as the receipt review queue. |

Run the bot in exactly one app instance. Two pollers on one token fight over updates.

## Linking

1. Open Settings > Telegram and press "Generate link code" (6 digits, valid 10 minutes, one active code per person).
2. In a private chat with the bot, send `/start 123456` or just the code.
3. The chat id is stored. Unlink from the same page.

Only private chats are served. Groups are ignored. An unlinked chat gets "Not linked." and nothing else. Wrong codes are limited to 5 tries per 10 minutes per chat. Only a hash of the code is stored.

## What it does

- `/balance`: net worth and account balances. `/today`: today's transactions. `/budget`: current budget progress.
- `/add <text>`: with the NL toggle on, the agent parses it. With it off, a deterministic parser reads amount, currency (`$`, `EUR`, `AED 40`), `today`/`yesterday`/`YYYY-MM-DD`, `@payee` (underscores become spaces), `#tag`. Example: `/add 12.50 coffee @Blue_Bottle #treat yesterday`.
- Free text goes to the agent (`source = telegram`).
- Voice notes are transcribed (needs an STT provider in Settings > Providers). The transcript is echoed before the agent answers.
- A photo of a receipt is stored as an attachment, read by OCR and saved as a draft transaction for the review queue. The reply links to it.
- When a change needs approval, the bot sends a card with Approve and Reject buttons. The button press checks that the chat is linked and that the approval belongs to the same household. Bulk-limit approvals say "approve in web UI" and cannot be approved from Telegram (see docs/DECISIONS.md).
- Master switch off: every reply is "Agent is off." (linking still works).

Everything runs as the agent actor: hidden accounts stay hidden, and the permission matrix applies.

## For other code

`import { sendTelegram, sendTelegramNudge } from "@/server/telegram"`:

- `sendTelegram(householdId, text, buttons?)` sends to every linked chat of the household and returns how many received it. It never throws.
- `sendTelegramNudge(householdId, text)` is the same with a limit of 3 per hour and one per 10 minutes per household (process local).
