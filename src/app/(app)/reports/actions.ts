"use server";

import { revalidatePath } from "next/cache";
import type { TrendData } from "@/components/charts/trend-chart";
import { addDays, addMonths } from "@/lib/engine";
import { todayInTz } from "@/lib/dates";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createReportDefinition, deleteReportDefinition, runDefinition } from "@/server/services/report-definitions";
import { getHousehold } from "@/server/services/household";
import { categoryTrends, type ReportResult } from "@/server/services/reports";

type Ok<T> = { ok: true } & T;
type Fail = { ok: false; error: string };

/** Category trends for the picker on /reports. Null on any expected failure. */
export async function loadTrendsAction(categoryIds: string[], granularity: "day" | "week" | "month"): Promise<TrendData | null> {
  try {
    const ctx = await getContext();
    const hh = await getHousehold(ctx, {});
    const today = todayInTz(hh.timezone);
    const from = granularity === "month" ? addMonths(`${today.slice(0, 7)}-01`, -11) : addDays(today, -26 * 7);
    const r = await categoryTrends(ctx, { categoryIds: categoryIds.length ? categoryIds : undefined, from, to: today, granularity });
    return { granularity: r.granularity, buckets: r.buckets, series: r.series };
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e;
  }
}

export async function previewReportAction(definition: unknown): Promise<Ok<{ result: ReportResult }> | Fail> {
  try {
    const result = await runDefinition(await getContext(), definition);
    return { ok: true, result };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function saveReportAction(input: {
  name: string;
  chartType: string;
  definition: unknown;
  shared: boolean;
}): Promise<Ok<{ id: string }> | Fail> {
  try {
    const r = await createReportDefinition(await getContext(), input as Parameters<typeof createReportDefinition>[1]);
    revalidatePath("/reports");
    return { ok: true, id: r.id };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function deleteReportAction(id: string): Promise<Ok<object> | Fail> {
  try {
    await deleteReportDefinition(await getContext(), { id });
    revalidatePath("/reports");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
