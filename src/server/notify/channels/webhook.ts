import { createHmac } from "node:crypto";
import { z } from "zod";
import { postJson, type ChannelImpl } from "./types";

export const SIGNATURE_HEADER = "X-NetWorthless-Signature";

const shape = {
  url: z.url().max(500),
  /** Explicit opt-in for receivers on a private network. */
  allowPrivate: z.boolean().optional(),
};
export const webhookConfigSchema = z.object({ ...shape, secret: z.string().min(16).max(256) });
/** Secret is generated server-side when omitted (and kept on update). */
export const webhookInputSchema = z.object({ ...shape, secret: z.string().min(16).max(256).optional() });
export type WebhookConfig = z.infer<typeof webhookConfigSchema>;

export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export const webhook: ChannelImpl<WebhookConfig> = {
  configSchema: webhookConfigSchema,
  inputSchema: webhookInputSchema,
  async send(config, message) {
    const raw = JSON.stringify({
      event: message.event,
      title: message.title,
      body: message.body,
      url: message.url ?? null,
      timestamp: new Date().toISOString(),
    });
    await postJson(config.url, null, {
      rawBody: raw,
      headers: { [SIGNATURE_HEADER]: signBody(config.secret, raw) },
      allowPrivate: config.allowPrivate,
      redact: [config.secret],
    });
  },
};
