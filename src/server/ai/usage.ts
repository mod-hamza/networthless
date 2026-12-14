import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentSettings, llmUsage } from "@/db/schema/agent";
import { household } from "@/db/schema/identity";
import { todayInTz } from "@/lib/dates";
import { RateLimitedError } from "../errors";

/** USD per 1M tokens [input, output]. Longest matching key (substring of the model id) wins. Unknown = 0. */
export const PRICE_TABLE: Record<string, [number, number]> = {
  "claude-haiku-5-5": [1, 5],
  "claude-sonnet-5-5": [3, 15],
  "claude-opus-5-5": [15, 75],
  "gpt-5-nano": [0.05, 0.4],
  "gpt-5-mini": [0.25, 2],
  "gpt-5": [1.25, 10],
  "gemini-2.5-flash-lite": [0.1, 0.4],
  "gemini-2.5-flash": [0.3, 2.5],
  "gemini-2.5-pro": [1.25, 10],
};

export function estimateCostCents(model: string, inputTokens: number, outputTokens: number): number {
  const m = model.toLowerCase();
  let best: string | null = null;
  for (const k of Object.keys(PRICE_TABLE)) if (m.includes(k) && (!best || k.length > best.length)) best = k;
  if (!best) return 0;
  const [pin, pout] = PRICE_TABLE[best];
  return ((inputTokens * pin + outputTokens * pout) / 1_000_000) * 100;
}

export const DEFAULT_CAP_CENTS = 1000;
export const DEFAULT_WARN_PERCENT = 80;

async function monthKey(householdId: string, now: Date): Promise<string> {
  const [h] = await db.select({ tz: household.timezone }).from(household).where(eq(household.id, householdId));
  return todayInTz(h?.tz ?? "UTC", now).slice(0, 7);
}

async function limits(householdId: string) {
  const [s] = await db
    .select({ cap: agentSettings.monthlyCapCents, warn: agentSettings.warnPercent })
    .from(agentSettings)
    .where(eq(agentSettings.householdId, householdId));
  return { capCents: s?.cap ?? DEFAULT_CAP_CENTS, warnPercent: s?.warn ?? DEFAULT_WARN_PERCENT };
}

export type CapStatus = {
  month: string;
  usedCents: number;
  capCents: number;
  percent: number;
  warn: boolean;
  overCap: boolean;
  inputTokens: number;
  outputTokens: number;
};

export async function capStatus(householdId: string, now: Date = new Date()): Promise<CapStatus> {
  const month = await monthKey(householdId, now);
  const [u] = await db
    .select()
    .from(llmUsage)
    .where(and(eq(llmUsage.householdId, householdId), eq(llmUsage.month, month)));
  const { capCents, warnPercent } = await limits(householdId);
  const usedCents = u ? Number(u.costCents) : 0;
  const percent = capCents > 0 ? (usedCents / capCents) * 100 : 100;
  return {
    month,
    usedCents,
    capCents,
    percent,
    warn: capCents > 0 ? percent >= warnPercent : true,
    overCap: usedCents >= capCents,
    inputTokens: u?.inputTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
  };
}

export async function assertUnderCap(householdId: string, now: Date = new Date()): Promise<void> {
  const s = await capStatus(householdId, now);
  if (s.overCap) {
    throw new RateLimitedError(`Monthly AI spend cap reached ($${(s.capCents / 100).toFixed(2)}). Raise it in Settings > Providers.`);
  }
}

/** Add tokens and estimated cost to this month's row; fire the 80% notification when the threshold is crossed. */
export async function recordUsage(args: {
  householdId: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  now?: Date;
}): Promise<{ costCents: number }> {
  const now = args.now ?? new Date();
  const input = Math.max(0, Math.round(args.inputTokens ?? 0));
  const output = Math.max(0, Math.round(args.outputTokens ?? 0));
  const cost = estimateCostCents(args.model, input, output);
  const month = await monthKey(args.householdId, now);
  const costStr = cost.toFixed(4);
  const [row] = await db
    .insert(llmUsage)
    .values({ householdId: args.householdId, month, inputTokens: input, outputTokens: output, costCents: costStr })
    .onConflictDoUpdate({
      target: [llmUsage.householdId, llmUsage.month],
      set: {
        inputTokens: sql`${llmUsage.inputTokens} + ${input}`,
        outputTokens: sql`${llmUsage.outputTokens} + ${output}`,
        costCents: sql`${llmUsage.costCents} + ${costStr}::numeric`,
        updatedAt: now,
      },
    })
    .returning({ cost: llmUsage.costCents });

  const after = Number(row.cost);
  const before = after - cost;
  const { capCents, warnPercent } = await limits(args.householdId);
  const threshold = (capCents * warnPercent) / 100;
  // Usage only grows within a month, so the crossing happens once per month.
  if (cost > 0 && capCents > 0 && before < threshold && after >= threshold) {
    try {
      const { emit } = await import("../services/notifications");
      await emit(db, args.householdId, {
        type: "budget_threshold",
        title: `AI spend at ${Math.round((after / capCents) * 100)}% of the monthly cap`,
        body: `$${(after / 100).toFixed(2)} of $${(capCents / 100).toFixed(2)} used this month. Calls stop at the cap.`,
        url: "/settings/providers",
        dedupeKey: `llm-cap-warn-${month}`,
      });
    } catch {
      // Notifications are best effort; never fail an LLM call over them.
    }
  }
  return { costCents: cost };
}
