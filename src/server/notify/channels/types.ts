import type { z } from "zod";
import { assertSafeUrl } from "../ssrf";

export type ChannelMessage = { title: string; body: string; url?: string; event: string };

export type ChannelImpl<C> = {
  /** Validates stored config (all fields required). */
  configSchema: z.ZodType<C>;
  /** Validates user input when creating or replacing config (may omit values the server fills). */
  inputSchema: z.ZodType<unknown>;
  send(config: C, message: ChannelMessage): Promise<void>;
};

export const SEND_TIMEOUT_MS = 10_000;

/** Never follow redirects: a 3xx can point at an internal address after the SSRF check passed. */
export async function postJson(
  url: string,
  body: unknown,
  opts: { headers?: Record<string, string>; allowPrivate?: boolean; redact?: string[]; rawBody?: string } = {},
): Promise<Response> {
  const safe = await assertSafeUrl(url, { allowPrivate: opts.allowPrivate });
  let res: Response;
  try {
    res = await fetch(safe, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: { "content-type": "application/json", ...opts.headers },
      body: opts.rawBody ?? JSON.stringify(body),
    });
  } catch (e) {
    const name = (e as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new Error("Request timed out after 10s");
    throw new Error(redact(`Request failed: ${(e as Error).message}`, opts.redact));
  }
  if (res.status >= 300) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {
      /* ignore */
    }
    const redirect = res.status < 400 ? " (redirects are not followed)" : "";
    throw new Error(redact(`HTTP ${res.status}${redirect}${detail ? `: ${detail}` : ""}`, opts.redact));
  }
  return res;
}

function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out;
}

export function plainText(m: ChannelMessage, max: number): string {
  const text = [m.title, m.body, m.url].filter(Boolean).join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
