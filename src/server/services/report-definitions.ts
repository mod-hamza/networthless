import { and, asc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { reportDefinition } from "@/db/schema/reporting";
import { addDays, addMonths } from "@/lib/engine";
import { periodDates, todayInTz, type WeekStart } from "@/lib/dates";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { getHousehold } from "./household";
import { checkReportShape, reportShape, runReport, type ReportResult } from "./reports";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const REPORT_CHART_TYPES = ["bar", "line", "donut", "table", "heatmap"] as const;
export type ReportChartType = (typeof REPORT_CHART_TYPES)[number];
export const REPORT_RANGES = ["this_month", "last_month", "last_30d", "last_90d", "ytd", "last_12m", "custom"] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

/** A saved report: the builder shape with a relative date range, so it stays current. */
export const reportDefinitionSchema = z
  .object({
    ...reportShape,
    range: z.enum(REPORT_RANGES).default("last_30d"),
    dateFrom: ISO_DATE.optional(),
    dateTo: ISO_DATE.optional(),
  })
  .superRefine((v, c) => {
    const msg = checkReportShape(v);
    if (msg) c.addIssue({ code: "custom", message: msg });
    if (v.range === "custom") {
      if (!v.dateFrom || !v.dateTo) c.addIssue({ code: "custom", message: "Pick a start and end date" });
      else if (v.dateFrom > v.dateTo) c.addIssue({ code: "custom", message: "Start date is after end date" });
    }
  });
export type ReportDefinitionBody = z.output<typeof reportDefinitionSchema>;

/** Concrete inclusive dates for a relative range, in the household timezone. */
export function resolveRange(
  def: Pick<ReportDefinitionBody, "range" | "dateFrom" | "dateTo">,
  tz: string,
  firstDayOfWeek: WeekStart = 1,
  now: Date = new Date(),
): { from: string; to: string } {
  const today = todayInTz(tz, now);
  switch (def.range) {
    case "this_month":
      return periodDates("month", tz, { now, firstDayOfWeek });
    case "last_month":
      return periodDates("month", tz, { now, firstDayOfWeek, offset: -1 });
    case "last_30d":
      return { from: addDays(today, -29), to: today };
    case "last_90d":
      return { from: addDays(today, -89), to: today };
    case "ytd":
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case "last_12m":
      return { from: addMonths(`${today.slice(0, 7)}-01`, -11), to: today };
    case "custom":
      return { from: def.dateFrom!, to: def.dateTo! };
  }
}

type Row = typeof reportDefinition.$inferSelect;
type Stored = Omit<ReportDefinitionBody, "dimensions" | "measures">;

export type ReportView = {
  id: string;
  name: string;
  chartType: ReportChartType;
  shared: boolean;
  definition: ReportDefinitionBody;
  createdAt: Date;
  updatedAt: Date;
};

function toView(r: Row): ReportView {
  const stored = (r.filters ?? {}) as Partial<Stored>;
  // Re-parse so old or hand-edited rows still produce a valid definition.
  const parsed = reportDefinitionSchema.safeParse({ ...stored, dimensions: r.dimensions, measures: r.measures });
  const definition = parsed.success ? parsed.data : reportDefinitionSchema.parse({});
  const chartType = (REPORT_CHART_TYPES as readonly string[]).includes(r.chartType) ? (r.chartType as ReportChartType) : "bar";
  return { id: r.id, name: r.name, chartType, shared: r.userId === null, definition, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

function columns(d: ReportDefinitionBody) {
  const { dimensions, measures, ...rest } = d;
  return { dimensions, measures, filters: rest as Stored };
}

/** Own reports plus household-shared ones (user_id null). */
const visible = (ctx: Pick<Context, "householdId" | "userId">) =>
  and(
    eq(reportDefinition.householdId, ctx.householdId),
    isNull(reportDefinition.deletedAt),
    or(isNull(reportDefinition.userId), eq(reportDefinition.userId, ctx.userId)),
  );

const NAME = z.string().trim().min(1).max(80);
const CHART = z.enum(REPORT_CHART_TYPES);

export const createReportDefinition = defineService({
  name: "reportDefinition.create",
  action: "reportDefinition.create",
  write: true,
  input: z.object({ name: NAME, chartType: CHART.default("bar"), definition: reportDefinitionSchema, shared: z.boolean().default(false) }),
  async handler(ctx, input, tx, { record }) {
    const [row] = await tx
      .insert(reportDefinition)
      .values({
        householdId: ctx.householdId,
        userId: input.shared ? null : ctx.userId,
        name: input.name,
        chartType: input.chartType,
        ...columns(input.definition),
      })
      .returning();
    await record("report_definition", row!.id, "create", null, row);
    return toView(row!);
  },
});

export const updateReportDefinition = defineService({
  name: "reportDefinition.update",
  action: "reportDefinition.update",
  write: true,
  input: z.object({ id: z.uuid(), name: NAME.optional(), chartType: CHART.optional(), definition: reportDefinitionSchema.optional() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(reportDefinition)
      .where(and(visible(ctx), eq(reportDefinition.id, input.id)));
    if (!before) throw new NotFoundError("Report not found");
    const [after] = await tx
      .update(reportDefinition)
      .set({
        ...(input.name ? { name: input.name } : {}),
        ...(input.chartType ? { chartType: input.chartType } : {}),
        ...(input.definition ? columns(input.definition) : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(reportDefinition.id, before.id), eq(reportDefinition.householdId, ctx.householdId)))
      .returning();
    await record("report_definition", before.id, "update", before, after);
    return toView(after!);
  },
});

export const deleteReportDefinition = defineService({
  name: "reportDefinition.delete",
  action: "reportDefinition.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(reportDefinition)
      .where(and(visible(ctx), eq(reportDefinition.id, input.id)));
    if (!before) throw new NotFoundError("Report not found");
    const [after] = await tx
      .update(reportDefinition)
      .set({ deletedAt: new Date() })
      .where(and(eq(reportDefinition.id, before.id), eq(reportDefinition.householdId, ctx.householdId)))
      .returning();
    await record("report_definition", before.id, "delete", before, after);
    return { id: before.id };
  },
});

export const listReportDefinitions = defineService({
  name: "reportDefinition.list",
  action: "reportDefinition.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select()
      .from(reportDefinition)
      .where(visible(ctx))
      .orderBy(asc(reportDefinition.name), asc(reportDefinition.id));
    return rows.map(toView);
  },
});

export const getReportDefinition = defineService({
  name: "reportDefinition.get",
  action: "reportDefinition.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select()
      .from(reportDefinition)
      .where(and(visible(ctx), eq(reportDefinition.id, input.id)));
    if (!row) throw new NotFoundError("Report not found");
    return toView(row);
  },
});

/** Run a definition (saved or draft) against today's data. */
export async function runDefinition(ctx: Context, definition: unknown): Promise<ReportResult & { range: { from: string; to: string } }> {
  const parsed = reportDefinitionSchema.safeParse(definition);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid report", parsed.error.issues);
  const hh = await getHousehold(ctx, {});
  const range = resolveRange(parsed.data, hh.timezone, hh.firstDayOfWeek as WeekStart);
  const { range: _range, dateFrom: _from, dateTo: _to, ...rest } = parsed.data;
  void [_range, _from, _to];
  const result = await runReport(ctx, { ...rest, dateFrom: range.from, dateTo: range.to });
  return { ...result, range };
}

export async function runSavedReport(ctx: Context, id: string) {
  const report = await getReportDefinition(ctx, { id });
  return { report, result: await runDefinition(ctx, report.definition) };
}

export type SavedReportWidget = { id: string; widgetType: string; name: string; chartType: ReportChartType };

/** Registry hook for the dashboard: one widget per saved report. The orchestrator wires these in. */
export async function savedReportWidgets(ctx: Context): Promise<SavedReportWidget[]> {
  const list = await listReportDefinitions(ctx, {});
  return list.map((r) => ({ id: r.id, widgetType: `saved-report:${r.id}`, name: r.name, chartType: r.chartType }));
}
