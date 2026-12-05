import type { ChannelType } from "@/db/schema/notifications";
import { discord } from "./discord";
import { ntfy } from "./ntfy";
import { telegram } from "./telegram";
import type { ChannelImpl, ChannelMessage } from "./types";
import { webhook } from "./webhook";

export type { ChannelMessage } from "./types";
export { SIGNATURE_HEADER, signBody } from "./webhook";

export const CHANNELS: Record<ChannelType, ChannelImpl<never>> = {
  telegram,
  discord,
  ntfy,
  webhook,
} as unknown as Record<ChannelType, ChannelImpl<never>>;

/** Validates stored config for the channel type, then sends. Throws Error with a user-safe message. */
export async function sendVia(type: ChannelType, config: unknown, message: ChannelMessage): Promise<void> {
  const impl = CHANNELS[type];
  const parsed = impl.configSchema.safeParse(config);
  if (!parsed.success) throw new Error(`Invalid channel config: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  await impl.send(parsed.data as never, message);
}
