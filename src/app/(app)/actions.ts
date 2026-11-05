"use server";

import { redirect } from "next/navigation";
import { clearSessionCookie, currentToken } from "@/server/auth/session";
import { logout } from "@/server/services/auth";

export async function logoutAction() {
  const token = await currentToken();
  if (token) await logout(token);
  await clearSessionCookie();
  redirect("/login");
}
