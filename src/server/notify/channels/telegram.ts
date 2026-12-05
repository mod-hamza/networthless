import { z } from "zod";
import { plainText, postJson, type ChannelImpl } from "./types";

const base = z.object({
  /** Falls back to TELEGRAM_BOT_TOKEN when empty. */
  botToken: z.string().trim().max(200).optional(),
  chatId: z.string().trim().min(1, "Chat id is required").max(100),
});
const token = (c: { botToken?: string }) => c.botToken || process.env.TELEGRAM_BOT_TOKEN || "";

export const telegramConfigSchema = base.refine((c) => Boolean(token(c)), {
  message: "Bot token is required (or set TELEGRAM_BOT_TOKEN on the server)",
  path: ["botToken"],
});
export type TelegramConfig = z.infer<typeof base>;

export const telegram: ChannelImpl<TelegramConfig> = {
  configSchema: telegramConfigSchema,
  inputSchema: telegramConfigSchema,
  async send(config, message) {
    const t = token(config);
    if (!t) throw new Error("Telegram bot token is not configured");
    const res = await postJson(
      `https://api.telegram.org/bot${encodeURIComponent(t)}/sendMessage`,
      { chat_id: config.chatId, text: plainText(message, 4000), disable_web_page_preview: true },
      { redact: [t, encodeURIComponent(t)] },
    );
    const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (json && json.ok === false) throw new Error(`Telegram: ${json.description ?? "request rejected"}`);
  },
};
