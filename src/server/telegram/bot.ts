import { Bot, type Context as GrammyContext } from "grammy";
import { handleCallback, handlePhoto, handleText, handleVoice, type TgMessage } from "./handlers";
import { botToken, scrub } from "./send";

const MAX_DOWNLOAD = 15 * 1024 * 1024;

type Fileish = { file_id: string; file_size?: number; mime_type?: string };

function toMessage(ctx: GrammyContext, token: string): TgMessage | null {
  const chat = ctx.chat;
  if (!chat) return null;
  const msg = ctx.message;
  const voice = msg?.voice as Fileish | undefined;
  const photo = msg?.photo?.[msg.photo.length - 1] as Fileish | undefined;
  const target = voice ?? photo;
  return {
    chatId: String(chat.id),
    chatType: chat.type,
    username: ctx.from?.username ?? null,
    text: msg?.text,
    hasVoice: !!voice,
    hasPhoto: !!photo,
    reply: (text, buttons) =>
      ctx.reply(text, {
        link_preview_options: { is_disabled: true },
        reply_markup: buttons?.length
          ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) }
          : undefined,
      }),
    download: target
      ? async () => {
          if ((target.file_size ?? 0) > MAX_DOWNLOAD) throw new Error("File is too large");
          const f = await ctx.api.getFile(target.file_id);
          if (!f.file_path) throw new Error("File unavailable");
          const res = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error("Download failed");
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > MAX_DOWNLOAD) throw new Error("File is too large");
          const name = f.file_path.split("/").pop() ?? (voice ? "voice.ogg" : "photo.jpg");
          return { bytes, mimeType: voice ? (voice.mime_type ?? "audio/ogg") : "image/jpeg", filename: name };
        }
      : undefined,
  };
}

export function createBot(token: string): Bot {
  const bot = new Bot(token);

  bot.on("message:text", async (ctx) => {
    const m = toMessage(ctx, token);
    if (m) await handleText(m);
  });
  bot.on("message:voice", async (ctx) => {
    const m = toMessage(ctx, token);
    if (m) await handleVoice(m);
  });
  bot.on("message:photo", async (ctx) => {
    const m = toMessage(ctx, token);
    if (m) await handlePhoto(m);
  });
  bot.on("callback_query:data", async (ctx) => {
    const chat = ctx.chat ?? ctx.callbackQuery.message?.chat;
    if (!chat) return;
    const message = ctx.callbackQuery.message;
    await handleCallback({
      chatId: String(chat.id),
      chatType: chat.type,
      data: ctx.callbackQuery.data,
      answer: (text) => ctx.answerCallbackQuery({ text: text.slice(0, 190) }),
      finish: message ? (text) => ctx.editMessageText(text.slice(0, 4000), { reply_markup: undefined }) : undefined,
    });
  });

  bot.catch((err) => {
    console.error("[telegram] handler error", scrub(err.error instanceof Error ? `${err.error.name}: ${err.error.message}` : "unknown"));
  });
  return bot;
}

const g = globalThis as unknown as { __nwBot?: Bot };

/** Start long polling once per process. Never throws into the web app. */
export async function startTelegramBot(): Promise<void> {
  const token = botToken();
  if (!token || process.env.TELEGRAM_ENABLED === "false" || g.__nwBot) return;
  const bot = createBot(token);
  g.__nwBot = bot;
  try {
    await bot.init();
    void bot.start({ drop_pending_updates: true }).catch((e) => {
      console.error("[telegram] polling stopped", scrub(e instanceof Error ? e.message : "error"));
      g.__nwBot = undefined;
    });
  } catch (e) {
    g.__nwBot = undefined;
    console.error("[telegram] failed to start", scrub(e instanceof Error ? e.message : "error"));
  }
}

let usernameCache: { name: string | null; at: number } | null = null;

/** Bot @username via getMe, cached for 10 minutes. Null when no token or Telegram is unreachable. */
export async function getBotUsername(): Promise<string | null> {
  const token = botToken();
  if (!token) return null;
  if (usernameCache && Date.now() - usernameCache.at < 600_000) return usernameCache.name;
  let name: string | null = null;
  try {
    const me = await (g.__nwBot ?? new Bot(token)).api.getMe();
    name = me.username ?? null;
  } catch {
    name = null;
  }
  usernameCache = { name, at: Date.now() };
  return name;
}
