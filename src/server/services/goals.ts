import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account, LIABILITY_ACCOUNT_TYPES } from "@/db/schema/accounts";
import { currency as currencyTable } from "@/db/schema/money";
import { goal, goalContribution } from "@/db/schema/planning";
import { todayInTz } from "@/lib/dates";
import {
  addDays,
  divHalfEven,
  milestonesCrossed,
  progressBps,
  projectedCompletion,
  requiredMonthlyContribution,
  type Completion,
} from "@/lib/engine";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService, type Helpers } from "../service";
import { getAccountBalances } from "./accounts";
import { householdInfo } from "./networth";
import { emit } from "./notifications";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const NAME = z.string().trim().min(1, "Name is required").max(80);
const MINOR = z.coerce.bigint();
const TARGET = MINOR.refine((v) => v > 0n, "Target must be above zero");
const PACE_DAYS = 90;

type GoalRow = typeof goal.$inferSelect;

export type GoalView = GoalRow & {
  linked: boolean;
  currencyDecimals: number;
  savedMinor: bigint;
  remainingMinor: bigint;
  progressBps: number;
  /** Needed each month to hit the deadline. null without a deadline. */
  requiredMonthly: bigint | null;
  /** Average net contribution per month over the last 90 days (manual goals). */
  monthlyPace: bigint;
  projected: Completion | null;
};

const visible = (ctx: Context, id?: string) =>
  and(eq(goal.householdId, ctx.householdId), isNull(goal.deletedAt), id ? eq(goal.id, id) : undefined);

async function loadGoal(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx.select().from(goal).where(visible(ctx, id));
  if (!row) throw new NotFoundError("Goal not found");
  return row;
}

async function loadAccountCurrency(tx: Tx, ctx: Context, id: string) {
  const [a] = await tx
    .select({ id: account.id, currency: account.currency })
    .from(account)
    .where(and(eq(account.id, id), eq(account.householdId, ctx.householdId), isNull(account.deletedAt)));
  if (!a) throw new NotFoundError("Account not found");
  return a;
}

/** Contribution sums per goal (all time) and the trailing window. */
async function contributionSums(tx: Tx, ctx: Context, goalIds: string[], since: string) {
  const all = new Map<string, bigint>();
  const recent = new Map<string, bigint>();
  if (goalIds.length === 0) return { all, recent };
  const rows = await tx
    .select({
      goalId: goalContribution.goalId,
      total: sql<string>`coalesce(sum(${goalContribution.amount}), 0)::text`,
      recent: sql<string>`coalesce(sum(${goalContribution.amount}) filter (where ${goalContribution.date} >= ${since}), 0)::text`,
    })
    .from(goalContribution)
    .where(
      and(
        eq(goalContribution.householdId, ctx.householdId),
        isNull(goalContribution.deletedAt),
        inArray(goalContribution.goalId, goalIds),
      ),
    )
    .groupBy(goalContribution.goalId);
  for (const r of rows) {
    all.set(r.goalId, BigInt(r.total));
    recent.set(r.goalId, BigInt(r.recent));
  }
  return { all, recent };
}

async function linkedBalances(ctx: Context): Promise<Map<string, bigint>> {
  const { accounts } = await getAccountBalances(ctx, { includeArchived: true });
  return new Map(accounts.map((a) => [a.id, BigInt(a.availableMinor)]));
}

async function toViews(tx: Tx, ctx: Context, rows: GoalRow[], today: string): Promise<GoalView[]> {
  const sums = await contributionSums(tx, ctx, rows.map((r) => r.id), addDays(today, -PACE_DAYS));
  const balances = rows.some((r) => r.accountId) ? await linkedBalances(ctx) : new Map<string, bigint>();
  const decimals = new Map((await tx.select().from(currencyTable)).map((c) => [c.code, c.decimals]));
  return rows.map((g) => {
    const linked = g.accountId !== null;
    let saved = linked ? (balances.get(g.accountId!) ?? 0n) : (sums.all.get(g.id) ?? 0n);
    if (saved < 0n) saved = 0n;
    const pace = linked ? 0n : divHalfEven(sums.recent.get(g.id) ?? 0n, 3n);
    return {
      ...g,
      linked,
      currencyDecimals: decimals.get(g.currency) ?? 2,
      savedMinor: saved,
      remainingMinor: saved >= g.targetAmount ? 0n : g.targetAmount - saved,
      progressBps: progressBps(g.targetAmount, saved),
      requiredMonthly: g.deadline
        ? requiredMonthlyContribution({ target: g.targetAmount, saved, today, deadline: g.deadline })
        : null,
      monthlyPace: pace > 0n ? pace : 0n,
      projected: projectedCompletion({ target: g.targetAmount, saved, monthlyContribution: pace, today }),
    };
  });
}

const goalFields = {
  name: NAME,
  targetAmount: TARGET,
  deadline: ISO_DATE.nullish(),
  accountId: z.uuid().nullish(),
  color: z.string().trim().max(32).nullish(),
  icon: z.string().trim().max(40).nullish(),
};

export const createGoal = defineService({
  name: "goal.create",
  action: "goal.create",
  write: true,
  input: z.object({
    ...goalFields,
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    let currency = input.currency;
    if (input.accountId) {
      const a = await loadAccountCurrency(tx, ctx, input.accountId);
      if (currency && currency !== a.currency) throw new ValidationError("Goal currency must match the linked account");
      currency = a.currency;
    }
    currency ??= (await householdInfo(tx, ctx.householdId)).base;
    const [row] = await tx
      .insert(goal)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        targetAmount: input.targetAmount,
        currency,
        deadline: input.deadline ?? null,
        accountId: input.accountId ?? null,
        color: input.color ?? null,
        icon: input.icon ?? null,
      })
      .returning();
    await record("goal", row!.id, "create", null, row);
    return row!;
  },
});

export const updateGoal = defineService({
  name: "goal.update",
  action: "goal.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: NAME.optional(),
    targetAmount: TARGET.optional(),
    deadline: ISO_DATE.nullish(),
    accountId: z.uuid().nullish(),
    color: z.string().trim().max(32).nullish(),
    icon: z.string().trim().max(40).nullish(),
    status: z.enum(["active", "archived"]).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadGoal(tx, ctx, input.id);
    const patch: Partial<typeof goal.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.targetAmount !== undefined) patch.targetAmount = input.targetAmount;
    if (input.deadline !== undefined) patch.deadline = input.deadline;
    if (input.color !== undefined) patch.color = input.color;
    if (input.icon !== undefined) patch.icon = input.icon;
    if (input.status !== undefined) patch.status = input.status;
    if (input.accountId !== undefined) {
      if (input.accountId) {
        const a = await loadAccountCurrency(tx, ctx, input.accountId);
        if (a.currency !== before.currency) throw new ValidationError("Goal currency must match the linked account");
      }
      patch.accountId = input.accountId;
    }
    if (Object.keys(patch).length === 0) return before;
    const [after] = await tx.update(goal).set(patch).where(visible(ctx, input.id)).returning();
    await record("goal", input.id, "update", before, after);
    return after!;
  },
});

export const deleteGoal = defineService({
  name: "goal.delete",
  action: "goal.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const before = await loadGoal(tx, ctx, input.id);
    const [after] = await tx.update(goal).set({ deletedAt: new Date() }).where(visible(ctx, input.id)).returning();
    await record("goal", input.id, "delete", before, after);
    return after!;
  },
});

export const listGoals = defineService({
  name: "goal.list",
  action: "goal.read",
  write: false,
  input: z.object({ today: ISO_DATE.optional(), includeArchived: z.boolean().optional() }),
  async handler(ctx, input, tx) {
    const info = await householdInfo(tx, ctx.householdId);
    const today = input.today ?? todayInTz(info.timezone);
    const rows = await tx
      .select()
      .from(goal)
      .where(and(visible(ctx), input.includeArchived ? undefined : inArray(goal.status, ["active", "achieved"])))
      .orderBy(asc(goal.createdAt), asc(goal.id));
    return toViews(tx, ctx, rows, today);
  },
});

export const getGoal = defineService({
  name: "goal.get",
  action: "goal.read",
  write: false,
  input: z.object({ id: z.uuid(), today: ISO_DATE.optional() }),
  async handler(ctx, input, tx) {
    const row = await loadGoal(tx, ctx, input.id);
    const today = input.today ?? todayInTz((await householdInfo(tx, ctx.householdId)).timezone);
    const [view] = await toViews(tx, ctx, [row], today);
    const contributions = await tx
      .select()
      .from(goalContribution)
      .where(
        and(
          eq(goalContribution.householdId, ctx.householdId),
          eq(goalContribution.goalId, row.id),
          isNull(goalContribution.deletedAt),
        ),
      )
      .orderBy(desc(goalContribution.date), desc(goalContribution.createdAt));
    return { goal: view!, contributions };
  },
});

/** Emit one notification per newly crossed milestone and keep goal status and lastMilestoneNotified in step. */
async function applyMilestones(tx: Tx, ctx: Context, g: GoalRow, oldSaved: bigint, newSaved: bigint, record: Helpers["record"]) {
  const crossed = milestonesCrossed(g.targetAmount, oldSaved, newSaved).filter((p) => p > g.lastMilestoneNotified);
  const reached = newSaved >= g.targetAmount;
  const patch: Partial<typeof goal.$inferInsert> = {};
  if (crossed.length > 0) patch.lastMilestoneNotified = Math.max(...crossed);
  if (reached && g.status === "active") patch.status = "achieved";
  if (!reached && g.status === "achieved") patch.status = "active";
  let after = g;
  if (Object.keys(patch).length > 0) {
    const [row] = await tx.update(goal).set(patch).where(visible(ctx, g.id)).returning();
    after = row!;
    await record("goal", g.id, "update", g, after);
  }
  for (const pct of crossed) {
    await emit(tx, ctx.householdId, {
      type: "goal_milestone",
      title: pct === 100 ? `Goal reached: ${g.name}` : `${g.name} is ${pct}% funded`,
      body: pct === 100 ? "Target met." : `Milestone ${pct}% reached.`,
      url: "/goals",
      dedupeKey: `goal:${g.id}:${pct}`,
    });
  }
  return { goal: after, crossed, reached: crossed.includes(100) };
}

export const addContribution = defineService({
  name: "goal.addContribution",
  action: "goal.update",
  write: true,
  input: z.object({
    goalId: z.uuid(),
    /** Signed minor units; negative = withdrawal. */
    amount: MINOR.refine((v) => v !== 0n, "Amount must not be zero"),
    date: ISO_DATE.optional(),
    note: z.string().trim().max(200).nullish(),
  }),
  async handler(ctx, input, tx, helpers) {
    const g = await loadGoal(tx, ctx, input.goalId);
    if (g.accountId) throw new ValidationError("This goal follows its linked account. Move money there instead.");
    const info = await householdInfo(tx, ctx.householdId);
    const date = input.date ?? todayInTz(info.timezone);
    const { all } = await contributionSums(tx, ctx, [g.id], date);
    const oldSaved = all.get(g.id) ?? 0n;
    const [contribution] = await tx
      .insert(goalContribution)
      .values({ householdId: ctx.householdId, goalId: g.id, date, amount: input.amount, note: input.note ?? null })
      .returning();
    await helpers.record("goal_contribution", contribution!.id, "create", null, contribution);
    const newSaved = oldSaved + input.amount;
    const res = await applyMilestones(tx, ctx, g, oldSaved < 0n ? 0n : oldSaved, newSaved < 0n ? 0n : newSaved, helpers.record);
    return { contribution: contribution!, goal: res.goal, crossed: res.crossed, reached: res.reached, savedMinor: newSaved < 0n ? 0n : newSaved };
  },
});

/** Linked goals move with the account balance, so milestones are checked here (job or page load). */
export const refreshGoalMilestones = defineService({
  name: "goal.refreshMilestones",
  action: "goal.update",
  write: true,
  input: z.object({}),
  async handler(ctx, _input, tx, helpers) {
    const rows = await tx
      .select()
      .from(goal)
      .where(and(visible(ctx), eq(goal.status, "active")));
    const linked = rows.filter((r) => r.accountId);
    if (linked.length === 0) return { notified: 0 };
    const balances = await linkedBalances(ctx);
    let notified = 0;
    for (const g of linked) {
      const saved = balances.get(g.accountId!) ?? 0n;
      // Treat everything below the highest already-notified milestone as old, so only new ones fire.
      const oldSaved = (g.targetAmount * BigInt(g.lastMilestoneNotified)) / 100n;
      const res = await applyMilestones(tx, ctx, g, oldSaved, saved < 0n ? 0n : saved, helpers.record);
      notified += res.crossed.length;
    }
    return { notified };
  },
});

/** What the goal form needs: base currency and the accounts a goal can follow, with currency decimals. */
export const goalFormOptions = defineService({
  name: "goal.formOptions",
  action: "goal.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const info = await householdInfo(tx, ctx.householdId);
    const rows = await tx
      .select({ id: account.id, name: account.name, type: account.type, currency: account.currency, decimals: currencyTable.decimals })
      .from(account)
      .innerJoin(currencyTable, eq(currencyTable.code, account.currency))
      .where(and(eq(account.householdId, ctx.householdId), isNull(account.deletedAt), eq(account.archived, false)))
      .orderBy(asc(account.sortOrder), asc(account.name));
    const [base] = await tx.select().from(currencyTable).where(eq(currencyTable.code, info.base));
    return {
      baseCurrency: info.base,
      baseDecimals: base?.decimals ?? info.baseDecimals,
      accounts: rows
        .filter((a) => !(LIABILITY_ACCOUNT_TYPES as readonly string[]).includes(a.type))
        .map(({ type: _type, ...a }) => a),
    };
  },
});
