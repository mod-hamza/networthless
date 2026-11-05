"use server";

import { redirect } from "next/navigation";
import { AppError } from "@/server/errors";
import { currentToken, requestMeta, setSessionCookie } from "@/server/auth/session";
import { login } from "@/server/services/auth";

export type FormState = { error?: string } | undefined;

export async function loginAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const s = await login(
      { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") },
      await requestMeta(),
      await currentToken(),
    );
    await setSessionCookie(s);
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  redirect("/dashboard");
}
