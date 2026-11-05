import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveSession, SESSION_TTL_MS, type NewSession, type RequestMeta } from "../services/auth";
import type { Context } from "../context";
import { clientIp } from "./ip";

export const SESSION_COOKIE = "nw_session";

export async function setSessionCookie(s: NewSession) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, s.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    expires: s.expiresAt,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

export async function currentToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function requestMeta(): Promise<RequestMeta> {
  const h = await headers();
  return { ip: clientIp(h.get("x-forwarded-for")), userAgent: h.get("user-agent") };
}

export type SessionContext = Context & { sessionId: string };

/** For server components / route handlers / actions: the Context, or null when signed out. */
export async function getContextOrNull(): Promise<SessionContext | null> {
  return resolveSession(await currentToken());
}

/** Context or redirect to /login. */
export async function getContext(): Promise<SessionContext> {
  const ctx = await getContextOrNull();
  if (!ctx) redirect("/login");
  return ctx;
}
