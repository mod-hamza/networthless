"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { saveLayout, WIDGET_TYPES } from "@/server/services/dashboard";
import { spendingByCategory } from "@/server/services/reports";
import type { DonutSlice } from "@/components/charts";

/** Subcategory spend for the donut drill-down. Null on any failure. */
export async function loadSubcategoriesAction(parentId: string, dateFrom: string, dateTo: string): Promise<DonutSlice[] | null> {
  try {
    const r = await spendingByCategory(await getContext(), { parentId, dateFrom, dateTo });
    return r.items;
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e;
  }
}

export type SaveLayoutInput = {
  layoutId?: string;
  name?: string;
  items: { i: string; type: string; x: number; y: number; w: number; h: number }[];
};
export type SaveLayoutResult = { ok: true; layoutId: string } | { ok: false; error: string };

export async function saveLayoutAction(input: SaveLayoutInput): Promise<SaveLayoutResult> {
  try {
    const known = new Set<string>(WIDGET_TYPES);
    const items = input.items.filter((i) => known.has(i.type)) as Parameters<typeof saveLayout>[1]["items"];
    const r = await saveLayout(await getContext(), { layoutId: input.layoutId, name: input.name, items });
    revalidatePath("/dashboard");
    return { ok: true, layoutId: r.layoutId };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
