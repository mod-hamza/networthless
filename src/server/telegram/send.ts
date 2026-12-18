import { chatIdsForHousehold } from "../services/telegram-link";

export type TgButton = { text: string; data: string };

const API = "https://api.telegram.org";

export function botToken(): string {
  return process.env.TELEGRAM_BOT_TOKEN ?? "";
}

/** Strip the token from anything that may end up in a log. */
export function scrub(message: string): string {
  const t = botToken();
  return t ? message.split(t).join("[token]").split(encodeURIComponent(t)).join("[token]") : message;
}

export async function tgApi<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
  const t = botToken();
  if (!t) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const res = await fetch(`${API}/bot${t}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
  if (!json?.ok) throw new Error(scrub(`Telegram ${method}: ${json?.description ?? `HTTP ${res.status}`}`));
  return json.result as T;
}

export function chunk(text: string, size = 4000): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export const keyboard = (buttons?: TgButton[][]) =>
  buttons?.length ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } : undefined;

/**
 * Proactive message to every linked chat of a household. Returns how many chats got it.
 * Reusable by notifications and summaries; it never throws (a dead chat must not break a job).
 */
export async function sendTelegram(householdId: string, text: string, buttons?: TgButton[][]): Promise<number> {
  if (!botToken()) return 0;
  let sent = 0;
  for (const chatId of await chatIdsForHousehold(householdId)) {
    try {
      for (const part of chunk(text)) {
        await tgApi("sendMessage", { chat_id: chatId, text: part, disable_web_page_preview: true, reply_markup: keyboard(buttons) });
      }
      sent += 1;
    } catch (e) {
      console.error("[telegram] send failed", scrub(e instanceof Error ? e.message : "error"));
    }
  }
  return sent;
}

/* Nudges: at most 3 per hour and one per 10 minutes per household. Process local. */
const NUDGE_MAX_PER_HOUR = 3;
const NUDGE_MIN_GAP_MS = 10 * 60_000;
const g = globalThis as unknown as { __nwNudges?: Map<string, number[]> };
const nudges = () => (g.__nwNudges ??= new Map<string, number[]>());

export function nudgeAllowed(householdId: string, now = Date.now()): boolean {
  const recent = (nudges().get(householdId) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= NUDGE_MAX_PER_HOUR) return false;
  if (recent.length && now - recent[recent.length - 1]! < NUDGE_MIN_GAP_MS) return false;
  nudges().set(householdId, [...recent, now]);
  return true;
}

/** Rate-limited proactive nudge. Returns false when suppressed. */
export async function sendTelegramNudge(householdId: string, text: string): Promise<boolean> {
  if (!nudgeAllowed(householdId)) return false;
  return (await sendTelegram(householdId, text)) > 0;
}
