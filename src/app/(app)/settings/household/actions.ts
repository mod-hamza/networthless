"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { saveHouseholdSettings } from "@/server/services/onboarding";

export type HouseholdState = { ok?: boolean; error?: string } | undefined;

export async function saveHouseholdAction(_prev: HouseholdState, form: FormData): Promise<HouseholdState> {
  try {
    const baseCurrency = form.get("baseCurrency");
    await saveHouseholdSettings(await getContext(), {
      name: String(form.get("name") ?? ""),
      timezone: String(form.get("timezone") ?? ""),
      firstDayOfWeek: Number(form.get("firstDayOfWeek") ?? 1),
      ...(typeof baseCurrency === "string" && baseCurrency ? { baseCurrency } : {}),
    });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/household");
  revalidatePath("/", "layout");
  return { ok: true };
}
