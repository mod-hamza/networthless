"use server";

import { redirect } from "next/navigation";
import { AppError } from "@/server/errors";
import { currentToken, requestMeta, setSessionCookie } from "@/server/auth/session";
import { loginPassword } from "@/server/services/auth";
import { verifyLogin2fa } from "@/server/services/security";

export type FormState = { error?: string; challengeToken?: string } | undefined;

export async function loginAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const r = await loginPassword(
      { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") },
      await requestMeta(),
      await currentToken(),
    );
    if ("needs2fa" in r) return { challengeToken: r.challengeToken };
    await setSessionCookie(r);
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  redirect("/dashboard");
}

export async function verify2faAction(_prev: FormState, form: FormData): Promise<FormState> {
  const challengeToken = String(form.get("challengeToken") ?? "");
  try {
    const s = await verifyLogin2fa(
      { challengeToken, code: String(form.get("code") ?? "") },
      await requestMeta(),
      await currentToken(),
    );
    await setSessionCookie(s);
  } catch (e) {
    if (e instanceof AppError) {
      // An expired challenge cannot be retried; send the user back to the password step.
      return e.code === "UNAUTHENTICATED" ? { error: e.message } : { error: e.message, challengeToken };
    }
    throw e;
  }
  redirect("/dashboard");
}
