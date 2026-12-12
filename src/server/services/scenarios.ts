import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { scenario } from "@/db/schema/planning";
import { applyScenario, forecast, type Adjustment, type ForecastResult } from "@/lib/engine";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { forecastOptions, loadForecastInput, type ForecastBundle } from "./forecast";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const NAME = z.string().trim().min(1, "Name is required").max(80);
const MINOR = z.coerce.bigint();
const BPS = z.number().int().min(-100_000).max(100_000);
const POSITIVE = MINOR.refine((v) => v > 0n, "Amount must be above zero");

const ruleSchema = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(1000),
  byWeekday: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  byMonthDay: z.union([z.number().int().min(-31).max(31), z.array(z.number().int().min(-31).max(31)).max(31)]).optional(),
  start: ISO_DATE,
  until: ISO_DATE.optional(),
  count: z.number().int().min(1).max(100_000).optional(),
});

/** Same shapes as the engine's Adjustment. Amounts are minor units in the household base currency. */
export const adjustmentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("category_pct"), categoryId: z.string().min(1), pctBps: BPS }),
  z.object({ type: z.literal("category_fixed"), categoryId: z.string().min(1), dailyDelta: MINOR }),
  z.object({ type: z.literal("add_recurring"), rule: ruleSchema, amount: MINOR, accountId: z.uuid(), sourceId: z.string().optional() }),
  z.object({ type: z.literal("remove_recurring"), sourceId: z.string().min(1), fromDate: ISO_DATE.optional() }),
  z.object({ type: z.literal("one_off"), date: ISO_DATE, amount: MINOR, accountId: z.uuid() }),
  z.object({ type: z.literal("income_change"), pctBps: BPS, sourceId: z.string().optional() }),
  z.object({ type: z.literal("extra_debt_payment"), accountId: z.uuid(), amount: POSITIVE, date: ISO_DATE, monthly: z.boolean().optional() }),
  z.object({
    type: z.literal("savings_contribution"),
    accountId: z.uuid(),
    amount: POSITIVE,
    date: ISO_DATE,
    monthly: z.boolean().optional(),
    toAccountId: z.uuid().optional(),
  }),
]);
export const adjustmentsSchema = z.array(adjustmentSchema).max(50);
export type ScenarioAdjustment = z.output<typeof adjustmentSchema>;

const HORIZON = z.union([z.literal(3), z.literal(6), z.literal(12)]);

const toJson = (adjs: ScenarioAdjustment[]) =>
  JSON.parse(JSON.stringify(adjs, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) as unknown;

type ScenarioRow = typeof scenario.$inferSelect;
export type ScenarioView = Omit<ScenarioRow, "adjustments"> & { adjustments: ScenarioAdjustment[] };

function view(row: ScenarioRow): ScenarioView {
  const parsed = adjustmentsSchema.safeParse(row.adjustments);
  return { ...row, adjustments: parsed.success ? parsed.data : [] };
}

const visible = (ctx: Context, id?: string) =>
  and(eq(scenario.householdId, ctx.householdId), isNull(scenario.deletedAt), id ? eq(scenario.id, id) : undefined);

async function loadScenario(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx.select().from(scenario).where(visible(ctx, id));
  if (!row) throw new NotFoundError("Scenario not found");
  return row;
}

export const createScenario = defineService({
  name: "scenario.create",
  action: "scenario.create",
  write: true,
  input: z.object({
    name: NAME,
    description: z.string().trim().max(500).nullish(),
    horizonMonths: HORIZON.default(12),
    adjustments: adjustmentsSchema.default([]),
  }),
  async handler(ctx, input, tx, { record }) {
    const [row] = await tx
      .insert(scenario)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        description: input.description ?? null,
        horizonMonths: input.horizonMonths,
        adjustments: toJson(input.adjustments),
      })
      .returning();
    await record("scenario", row!.id, "create", null, row);
    return view(row!);
  },
});

export const updateScenario = defineService({
  name: "scenario.update",
  action: "scenario.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: NAME.optional(),
    description: z.string().trim().max(500).nullish(),
    horizonMonths: HORIZON.optional(),
    adjustments: adjustmentsSchema.optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadScenario(tx, ctx, input.id);
    const patch: Partial<typeof scenario.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.horizonMonths !== undefined) patch.horizonMonths = input.horizonMonths;
    if (input.adjustments !== undefined) patch.adjustments = toJson(input.adjustments);
    if (Object.keys(patch).length === 0) return view(before);
    const [after] = await tx.update(scenario).set(patch).where(visible(ctx, input.id)).returning();
    await record("scenario", input.id, "update", before, after);
    return view(after!);
  },
});

export const deleteScenario = defineService({
  name: "scenario.delete",
  action: "scenario.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadScenario(tx, ctx, input.id);
    const [after] = await tx.update(scenario).set({ deletedAt: new Date() }).where(visible(ctx, input.id)).returning();
    await record("scenario", input.id, "delete", before, after);
    return view(after!);
  },
});

export const listScenarios = defineService({
  name: "scenario.list",
  action: "scenario.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx.select().from(scenario).where(visible(ctx)).orderBy(asc(scenario.createdAt), asc(scenario.id));
    return rows.map(view);
  },
});

export const getScenario = defineService({
  name: "scenario.get",
  action: "scenario.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    return view(await loadScenario(tx, ctx, input.id));
  },
});

export type SeriesSummary = {
  result: ForecastResult;
  endBalance: bigint;
  lowestBalance: bigint;
  firstNegativeDate: string | null;
};

function summarize(result: ForecastResult): SeriesSummary {
  const days = result.days;
  return {
    result,
    endBalance: days.length ? days[days.length - 1]!.balance : 0n,
    lowestBalance: days.reduce((m, d) => (d.balance < m ? d.balance : m), days[0]?.balance ?? 0n),
    firstNegativeDate: result.firstNegativeDate,
  };
}

/** Pure: never touches stored data. applyScenario copies the baseline input. */
function runOn(bundle: ForecastBundle, adjustments: ScenarioAdjustment[]): SeriesSummary {
  return summarize(forecast(applyScenario(bundle.input, adjustments as Adjustment[])));
}

const runOptions = forecastOptions.omit({ horizonMonths: true }).extend({ horizonMonths: HORIZON.optional() });

export type ScenarioRun = {
  today: string;
  baseCurrency: string;
  decimals: number;
  horizonMonths: number;
  warnings: string[];
  baseline: SeriesSummary;
  scenario: SeriesSummary;
  /** Scenario end balance minus baseline end balance. */
  endDelta: bigint;
};

export const runScenario = defineService({
  name: "scenario.run",
  action: "scenario.read",
  write: false,
  input: z.object({
    id: z.uuid().optional(),
    adjustments: adjustmentsSchema.optional(),
    options: runOptions.optional(),
  }),
  async handler(ctx, input, tx): Promise<ScenarioRun> {
    let adjustments = input.adjustments;
    let horizon = input.options?.horizonMonths;
    if (input.id) {
      const row = view(await loadScenario(tx, ctx, input.id));
      adjustments ??= row.adjustments;
      horizon ??= row.horizonMonths as 3 | 6 | 12;
    }
    if (!adjustments) throw new ValidationError("Pass a scenario id or adjustments");
    const bundle = await loadForecastInput(tx, ctx, { ...input.options, horizonMonths: horizon ?? 12 });
    const baseline = summarize(forecast(bundle.input));
    const alt = runOn(bundle, adjustments);
    return {
      today: bundle.today,
      baseCurrency: bundle.baseCurrency,
      decimals: bundle.decimals,
      horizonMonths: bundle.horizonMonths,
      warnings: bundle.warnings,
      baseline,
      scenario: alt,
      endDelta: alt.endBalance - baseline.endBalance,
    };
  },
});

export type ScenarioComparison = {
  today: string;
  baseCurrency: string;
  decimals: number;
  horizonMonths: number;
  warnings: string[];
  baseline: SeriesSummary;
  scenarios: { id: string; name: string; summary: SeriesSummary; endDelta: bigint }[];
};

export const compareScenarios = defineService({
  name: "scenario.compare",
  action: "scenario.read",
  write: false,
  input: z.object({
    ids: z.array(z.uuid()).min(1).max(5),
    options: forecastOptions.optional(),
  }),
  async handler(ctx, input, tx): Promise<ScenarioComparison> {
    const rows = await tx
      .select()
      .from(scenario)
      .where(and(visible(ctx), inArray(scenario.id, input.ids)));
    if (rows.length !== new Set(input.ids).size) throw new NotFoundError("Scenario not found");
    const byId = new Map(rows.map((r) => [r.id, view(r)]));
    const bundle = await loadForecastInput(tx, ctx, input.options ?? {});
    const baseline = summarize(forecast(bundle.input));
    return {
      today: bundle.today,
      baseCurrency: bundle.baseCurrency,
      decimals: bundle.decimals,
      horizonMonths: bundle.horizonMonths,
      warnings: bundle.warnings,
      baseline,
      scenarios: [...new Set(input.ids)].map((id) => {
        const s = byId.get(id)!;
        const summary = runOn(bundle, s.adjustments);
        return { id, name: s.name, summary, endDelta: summary.endBalance - baseline.endBalance };
      }),
    };
  },
});
