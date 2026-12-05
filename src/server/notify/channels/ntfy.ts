import { z } from "zod";
import { postJson, type ChannelImpl } from "./types";

export const ntfyConfigSchema = z.object({
  serverUrl: z.url().max(300).default("https://ntfy.sh"),
  topic: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, "Topic may only contain letters, digits, - and _"),
  token: z.string().trim().max(200).optional(),
  /** Explicit opt-in for self-hosted servers on a private network. */
  allowPrivate: z.boolean().optional(),
});
export type NtfyConfig = z.infer<typeof ntfyConfigSchema>;

export const ntfy: ChannelImpl<NtfyConfig> = {
  configSchema: ntfyConfigSchema,
  inputSchema: ntfyConfigSchema,
  async send(config, message) {
    // JSON publish to the server root keeps non-ASCII titles out of HTTP headers.
    await postJson(
      config.serverUrl,
      {
        topic: config.topic,
        title: message.title,
        message: message.body || message.title,
        ...(message.url ? { click: message.url } : {}),
        tags: ["moneybag"],
      },
      {
        headers: config.token ? { authorization: `Bearer ${config.token}` } : {},
        allowPrivate: config.allowPrivate,
        redact: config.token ? [config.token] : [],
      },
    );
  },
};
