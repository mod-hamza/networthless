import { z } from "zod";

/**
 * Pure rule matcher. No I/O. Used by the rules service, the categorization
 * pipeline and the preview endpoint.
 */

export const CONDITION_FIELDS = [
  "payee",
  "raw_payee",
  "amount",
  "account",
  "currency",
  "weekday",
  "day_of_month",
  "tag",
] as const;
export const CONDITION_OPS = ["contains", "equals", "regex", "between", "in", "gt", "lt"] as const;
export const ACTION_TYPES = [
  "set_category",
  "add_tags",
  "set_payee",
  "set_project",
  "mark_reviewed",
  "link_loan_payment",
] as const;

export type ConditionField = (typeof CONDITION_FIELDS)[number];
export type ConditionOp = (typeof CONDITION_OPS)[number];

export const MAX_REGEX_LENGTH = 200;
/** Text fed to a regex is truncated to this many chars (ReDoS bound). */
export const MAX_REGEX_INPUT = 300;
export const MAX_CONDITIONS = 20;

const OPS_BY_FIELD: Record<ConditionField, readonly ConditionOp[]> = {
  payee: ["contains", "equals", "regex", "in"],
  raw_payee: ["contains", "equals", "regex", "in"],
  tag: ["contains", "equals", "regex", "in"],
  amount: ["equals", "gt", "lt", "between", "in"],
  account: ["equals", "in"],
  currency: ["equals", "in"],
  weekday: ["equals", "in"],
  day_of_month: ["equals", "in", "gt", "lt", "between"],
};

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** Heuristic ReDoS guard: a quantified group that itself contains a quantifier, e.g. (a+)+ or (a|aa)*. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,\d*\})/;
const ALTERNATION_QUANTIFIED = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,\d*\})/;

/** Returns a compiled regex or null when the pattern is too long, risky or invalid. */
export function safeRegex(pattern: string): RegExp | null {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_REGEX_LENGTH) return null;
  if (NESTED_QUANTIFIER.test(pattern) || ALTERNATION_QUANTIFIED.test(pattern)) return null;
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

const scalar = z.union([z.string().max(300), z.number()]);
const conditionValue = z.union([scalar, z.array(scalar).min(1).max(100)]);

const conditionSchema = z
  .object({
    field: z.enum(CONDITION_FIELDS),
    op: z.enum(CONDITION_OPS),
    value: conditionValue,
  })
  .superRefine((c, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message, path: ["value"] });
    if (!OPS_BY_FIELD[c.field].includes(c.op)) {
      ctx.addIssue({ code: "custom", message: `Operator ${c.op} is not valid for ${c.field}`, path: ["op"] });
      return;
    }
    const v = c.value;
    if (c.op === "in") {
      if (!Array.isArray(v)) return bad("Operator in needs a list");
    } else if (c.op === "between") {
      if (!Array.isArray(v) || v.length !== 2) return bad("Operator between needs [min, max]");
    } else if (Array.isArray(v)) {
      return bad("Value must be a single value");
    }
    if (c.op === "regex") {
      if (typeof v !== "string" || !safeRegex(v)) return bad(`Regex is invalid, risky or longer than ${MAX_REGEX_LENGTH} characters`);
    }
    const items = Array.isArray(v) ? v : [v];
    if (c.field === "amount") {
      if (!items.every((x) => toMinor(x) !== null)) return bad("Amount must be integer minor units");
    }
    if (c.field === "day_of_month") {
      if (!items.every((x) => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= 31)) return bad("Day must be 1-31");
    }
    if (c.field === "weekday") {
      if (!items.every((x) => toWeekday(x) !== null)) return bad("Weekday must be 0-6 (Sunday = 0) or sun..sat");
    }
  });

const conditionList = z.array(conditionSchema).min(1).max(MAX_CONDITIONS);

export const conditionsSchema = z.union([
  z.object({ all: conditionList }).strict(),
  z.object({ any: conditionList }).strict(),
]);

const uuid = z.uuid();
export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_category"), value: uuid }),
  z.object({ type: z.literal("add_tags"), value: z.array(uuid).min(1).max(50) }),
  z.object({ type: z.literal("set_payee"), value: z.string().trim().min(1).max(120) }),
  z.object({ type: z.literal("set_project"), value: uuid }),
  z.object({ type: z.literal("mark_reviewed"), value: z.boolean().default(true) }),
  z.object({ type: z.literal("link_loan_payment"), value: uuid }),
]);
export const actionsSchema = z.array(actionSchema).min(1).max(20);

export type RuleConditions = z.output<typeof conditionsSchema>;
export type RuleCondition = z.output<typeof conditionSchema>;
export type RuleAction = z.output<typeof actionSchema>;

/** Facts about one transaction. Amount is signed minor units in the transaction currency. */
export type TxFacts = {
  payee?: string | null;
  rawPayee?: string | null;
  amount: bigint;
  accountId: string;
  currency: string;
  /** YYYY-MM-DD */
  date: string;
  /** Tag names (matched case-insensitively). */
  tags?: string[];
};

export type RuleLike = {
  id: string;
  enabled?: boolean;
  conditions: unknown;
  actions: unknown;
};

export type RuleMatch = { ruleId: string; actions: RuleAction[] };

function toMinor(x: unknown): bigint | null {
  if (typeof x === "number") return Number.isInteger(x) ? BigInt(x) : null;
  if (typeof x === "string" && /^-?\d+$/.test(x.trim())) return BigInt(x.trim());
  return null;
}

function toWeekday(x: unknown): number | null {
  if (typeof x === "number") return Number.isInteger(x) && x >= 0 && x <= 6 ? x : null;
  if (typeof x === "string") {
    const i = WEEKDAYS.indexOf(x.trim().toLowerCase().slice(0, 3) as (typeof WEEKDAYS)[number]);
    return i >= 0 ? i : null;
  }
  return null;
}

/** 0 = Sunday. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const norm = (s: string) => s.trim().toLowerCase();
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

function textMatch(op: ConditionOp, values: string[], value: unknown): boolean {
  if (values.length === 0) return false;
  switch (op) {
    case "contains": {
      const needle = norm(String(value));
      return needle !== "" && values.some((s) => norm(s).includes(needle));
    }
    case "equals": {
      const needle = norm(String(value));
      return values.some((s) => norm(s) === needle);
    }
    case "in": {
      const set = new Set(list(value).map((x) => norm(String(x))));
      return values.some((s) => set.has(norm(s)));
    }
    case "regex": {
      const re = safeRegex(String(value));
      if (!re) return false;
      return values.some((s) => {
        try {
          return re.test(s.slice(0, MAX_REGEX_INPUT));
        } catch {
          return false;
        }
      });
    }
    default:
      return false;
  }
}

function numberMatch(op: ConditionOp, actual: bigint, value: unknown, parse: (x: unknown) => bigint | null): boolean {
  const items = list(value).map(parse);
  if (items.some((x) => x === null)) return false;
  const v = items as bigint[];
  switch (op) {
    case "equals":
      return actual === v[0];
    case "gt":
      return actual > v[0];
    case "lt":
      return actual < v[0];
    case "between":
      return v.length === 2 && actual >= (v[0] < v[1] ? v[0] : v[1]) && actual <= (v[0] < v[1] ? v[1] : v[0]);
    case "in":
      return v.includes(actual);
    default:
      return false;
  }
}

/** Evaluate one condition against facts. Never throws. Amount compares the magnitude (sign ignored). */
export function matchCondition(c: RuleCondition, f: TxFacts): boolean {
  try {
    switch (c.field) {
      case "payee":
        return textMatch(c.op, f.payee ? [f.payee] : [], c.value);
      case "raw_payee":
        return textMatch(c.op, f.rawPayee ? [f.rawPayee] : [], c.value);
      case "tag":
        return textMatch(c.op, f.tags ?? [], c.value);
      case "account":
        return textMatch(c.op, [f.accountId], c.value);
      case "currency":
        return textMatch(c.op, [f.currency], c.value);
      case "amount": {
        const mag = f.amount < 0n ? -f.amount : f.amount;
        return numberMatch(c.op, mag, c.value, toMinor);
      }
      case "weekday":
        return numberMatch(c.op, BigInt(weekdayOf(f.date)), c.value, (x) => {
          const w = toWeekday(x);
          return w === null ? null : BigInt(w);
        });
      case "day_of_month":
        return numberMatch(c.op, BigInt(Number(f.date.slice(8, 10))), c.value, (x) => (typeof x === "number" ? BigInt(x) : null));
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/** True when every (all) or at least one (any) condition matches. Invalid conditions never match. */
export function matchConditions(conditions: unknown, facts: TxFacts): boolean {
  const parsed = conditionsSchema.safeParse(conditions);
  if (!parsed.success) return false;
  const p = parsed.data;
  return "all" in p ? p.all.every((c) => matchCondition(c, facts)) : p.any.some((c) => matchCondition(c, facts));
}

/** Rules are passed already ordered; first enabled, valid, matching rule wins. */
export function evaluate(rules: RuleLike[], facts: TxFacts): RuleMatch | null {
  for (const r of rules) {
    if (r.enabled === false) continue;
    if (!matchConditions(r.conditions, facts)) continue;
    const actions = actionsSchema.safeParse(r.actions);
    if (!actions.success) continue;
    return { ruleId: r.id, actions: actions.data };
  }
  return null;
}
