"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { enterDemo, exitDemo, purgeDemo } from "@/server/services/demo";

export type DemoState = { error?: string } | undefined;

async function run(fn: () => Promise<unknown>, to: string): Promise<DemoState> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(to);
}

export async function enterDemoAction(): Promise<DemoState> {
  return run(async () => enterDemo(await getContext()), "/dashboard");
}

export async function exitDemoAction(): Promise<DemoState> {
  return run(async () => exitDemo(await getContext()), "/settings/demo");
}

export async function purgeDemoAction(): Promise<DemoState> {
  return run(async () => purgeDemo(await getContext()), "/settings/demo");
}
