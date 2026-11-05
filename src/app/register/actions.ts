"use server";

import { redirect } from "next/navigation";
import { AppError } from "@/server/errors";
import { requestMeta, setSessionCookie } from "@/server/auth/session";
import { register } from "@/server/services/auth";
import type { FormState } from "../login/actions";

export async function registerAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const s = await register(
      {
        name: String(form.get("name") ?? ""),
        email: String(form.get("email") ?? ""),
        password: String(form.get("password") ?? ""),
        baseCurrency: String(form.get("baseCurrency") ?? "USD"),
        timezone: String(form.get("timezone") ?? "UTC"),
      },
      await requestMeta(),
    );
    await setSessionCookie(s);
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  redirect("/dashboard");
}
