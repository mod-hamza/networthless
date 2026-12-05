import { z } from "zod";
import { plainText, postJson, type ChannelImpl } from "./types";

export const discordConfigSchema = z.object({
  webhookUrl: z
    .url()
    .max(500)
    .refine((u) => {
      try {
        const x = new URL(u);
        return (
          x.protocol === "https:" &&
          (x.hostname === "discord.com" || x.hostname.endsWith(".discord.com") || x.hostname === "discordapp.com") &&
          x.pathname.startsWith("/api/webhooks/")
        );
      } catch {
        return false;
      }
    }, "Must be a Discord webhook URL (https://discord.com/api/webhooks/...)"),
});
export type DiscordConfig = z.infer<typeof discordConfigSchema>;

export const discord: ChannelImpl<DiscordConfig> = {
  configSchema: discordConfigSchema,
  inputSchema: discordConfigSchema,
  async send(config, message) {
    const content = plainText({ ...message, title: `**${message.title}**` }, 2000);
    await postJson(config.webhookUrl, { content, allowed_mentions: { parse: [] } }, { redact: [config.webhookUrl] });
  },
};
