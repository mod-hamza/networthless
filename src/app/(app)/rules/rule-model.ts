import {
  ACTION_TYPES,
  type ConditionField,
  type ConditionOp,
  type RuleAction,
  type RuleConditions,
} from "@/lib/rules/match";
import { fromMinor, toMinor } from "@/lib/money";

export type ActionType = (typeof ACTION_TYPES)[number];

export const FIELD_LABELS: Record<ConditionField, string> = {
  payee: "Payee",
  raw_payee: "Raw payee",
  amount: "Amount",
  account: "Account",
  currency: "Currency",
  weekday: "Weekday",
  day_of_month: "Day of month",
  tag: "Tag",
};

export const OP_LABELS: Record<ConditionOp, string> = {
  contains: "contains",
  equals: "is",
  regex: "matches regex",
  between: "between",
  in: "is one of",
  gt: "greater than",
  lt: "less than",
};

export const ACTION_LABELS: Record<ActionType, string> = {
  set_category: "Set category",
  add_tags: "Add tags",
  set_payee: "Set payee",
  set_project: "Set project",
  mark_reviewed: "Mark reviewed",
  link_loan_payment: "Link loan payment account",
};

/** Ops allowed per field. Mirrors OPS_BY_FIELD in src/lib/rules/match.ts. */
export const FIELD_OPS: Record<ConditionField, ConditionOp[]> = {
  payee: ["contains", "equals", "regex", "in"],
  raw_payee: ["contains", "equals", "regex", "in"],
  tag: ["contains", "equals", "regex", "in"],
  amount: ["equals", "gt", "lt", "between", "in"],
  account: ["equals"],
  currency: ["equals", "in"],
  weekday: ["equals", "in"],
  day_of_month: ["equals", "gt", "lt", "between", "in"],
};

export const WEEKDAYS = [
  { value: "sun", label: "Sunday" },
  { value: "mon", label: "Monday" },
  { value: "tue", label: "Tuesday" },
  { value: "wed", label: "Wednesday" },
  { value: "thu", label: "Thursday" },
  { value: "fri", label: "Friday" },
  { value: "sat", label: "Saturday" },
];

export type CondRow = { key: string; field: ConditionField; op: ConditionOp; value: string; value2: string };
export type ActRow = {
  key: string;
  type: ActionType;
  category: string;
  tags: string[];
  payee: string;
  project: string;
  account: string;
};
export type RuleForm = {
  name: string;
  match: "all" | "any";
  enabled: boolean;
  conditions: CondRow[];
  actions: ActRow[];
};

export type Option = { id: string; label: string };
export type TreeNode = { id: string; name: string; children: TreeNode[] };

let seq = 0;
export const nextKey = () => `k${++seq}`;

export function flattenTree(nodes: TreeNode[], parent?: string): Option[] {
  return nodes.flatMap((n) => {
    const label = parent ? `${parent} / ${n.name}` : n.name;
    return [{ id: n.id, label }, ...flattenTree(n.children, label)];
  });
}

export function valueKind(field: ConditionField, op: ConditionOp): "text" | "amount" | "int" | "account" | "weekday" | "pair" {
  if (op === "between") return "pair";
  if (field === "account") return "account";
  if (field === "weekday" && op === "equals") return "weekday";
  if (field === "weekday") return "text";
  if (field === "amount") return "amount";
  if (field === "day_of_month") return "int";
  return "text";
}

export function emptyCondition(): CondRow {
  return { key: nextKey(), field: "payee", op: "contains", value: "", value2: "" };
}

export function emptyAction(): ActRow {
  return { key: nextKey(), type: "set_category", category: "", tags: [], payee: "", project: "", account: "" };
}

export type RulePrefill = { payee?: string; categoryId?: string };

/** New-rule form seeded from /rules?payee=&category= (payee contains X -> set category Y). */
export function prefilledForm(p: RulePrefill): RuleForm {
  const form = emptyForm();
  const payee = p.payee?.trim();
  if (payee) {
    form.name = payee.slice(0, 120);
    form.conditions = [{ ...form.conditions[0], field: "payee", op: "contains", value: payee }];
  }
  if (p.categoryId) form.actions = [{ ...form.actions[0], type: "set_category", category: p.categoryId }];
  return form;
}

export function emptyForm(): RuleForm {
  return { name: "", match: "all", enabled: true, conditions: [emptyCondition()], actions: [emptyAction()] };
}

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);

/** Form rows to the JSON the rules service expects. Throws Error with a plain message for bad local input. */
export function buildConditions(form: RuleForm, decimals: number): RuleConditions {
  const conds = form.conditions.map((c) => {
    const kind = valueKind(c.field, c.op);
    const fail = (msg: string): never => {
      throw new Error(`${FIELD_LABELS[c.field]}: ${msg}`);
    };
    let value: string | number | (string | number)[];
    if (kind === "pair") {
      const a = c.value.trim();
      const b = c.value2.trim();
      if (!a || !b) fail("enter both ends of the range");
      value = c.field === "amount" ? [toMinor(a, decimals).toString(), toMinor(b, decimals).toString()] : [Number(a), Number(b)];
    } else if (c.op === "in") {
      const items = list(c.value);
      if (items.length === 0) fail("enter at least one value");
      value =
        c.field === "amount"
          ? items.map((x) => toMinor(x, decimals).toString())
          : c.field === "day_of_month"
            ? items.map(Number)
            : items;
    } else {
      const v = c.value.trim();
      if (!v) fail("enter a value");
      if (kind === "amount") value = toMinor(v, decimals).toString();
      else if (kind === "int") value = Number(v);
      else value = c.field === "currency" ? v.toUpperCase() : v;
    }
    return { field: c.field, op: c.op, value };
  });
  return (form.match === "all" ? { all: conds } : { any: conds }) as RuleConditions;
}

export function buildActions(form: RuleForm): RuleAction[] {
  return form.actions.map((a): RuleAction => {
    switch (a.type) {
      case "set_category":
        if (!a.category) throw new Error("Pick a category to set");
        return { type: a.type, value: a.category };
      case "add_tags":
        if (a.tags.length === 0) throw new Error("Pick at least one tag");
        return { type: a.type, value: a.tags };
      case "set_payee":
        if (!a.payee.trim()) throw new Error("Enter a payee name");
        return { type: a.type, value: a.payee.trim() };
      case "set_project":
        if (!a.project) throw new Error("Pick a project");
        return { type: a.type, value: a.project };
      case "mark_reviewed":
        return { type: a.type, value: true };
      case "link_loan_payment":
        if (!a.account) throw new Error("Pick a loan or mortgage account");
        return { type: a.type, value: a.account };
    }
  });
}

type StoredCondition = { field: ConditionField; op: ConditionOp; value: unknown };

/** Stored rule JSON to form rows (edit). Amount values convert back to decimal strings. */
export function ruleToForm(
  r: { name: string; enabled: boolean; conditions: unknown; actions: unknown },
  decimals: number,
): RuleForm {
  const cond = (r.conditions ?? {}) as { all?: StoredCondition[]; any?: StoredCondition[] };
  const match: "all" | "any" = cond.any ? "any" : "all";
  const stored = cond.any ?? cond.all ?? [];
  const conditions: CondRow[] = stored.map((c) => {
    const kind = valueKind(c.field, c.op);
    const toDec = (x: unknown) => (c.field === "amount" ? fromMinor(String(x), decimals) : String(x));
    let value = "";
    let value2 = "";
    if (kind === "pair" && Array.isArray(c.value)) {
      value = toDec(c.value[0]);
      value2 = toDec(c.value[1]);
    } else if (Array.isArray(c.value)) {
      value = c.value.map(toDec).join(", ");
    } else if (c.value !== undefined && c.value !== null) {
      value = toDec(c.value);
    }
    return { key: nextKey(), field: c.field, op: c.op, value, value2 };
  });
  const actions: ActRow[] = ((r.actions ?? []) as RuleAction[]).map((a) => {
    const row = emptyAction();
    row.type = a.type;
    if (a.type === "set_category") row.category = a.value;
    else if (a.type === "add_tags") row.tags = a.value;
    else if (a.type === "set_payee") row.payee = a.value;
    else if (a.type === "set_project") row.project = a.value;
    else if (a.type === "link_loan_payment") row.account = a.value;
    return row;
  });
  return {
    name: r.name,
    match,
    enabled: r.enabled,
    conditions: conditions.length ? conditions : [emptyCondition()],
    actions: actions.length ? actions : [emptyAction()],
  };
}

export function describeCondition(c: StoredCondition, decimals: number, accounts: Map<string, string>): string {
  const fmt = (x: unknown) => {
    if (c.field === "amount") return fromMinor(String(x), decimals);
    if (c.field === "account") return accounts.get(String(x)) ?? "account";
    return String(x);
  };
  const v = Array.isArray(c.value) ? c.value.map(fmt).join(c.op === "between" ? " to " : ", ") : fmt(c.value);
  return `${FIELD_LABELS[c.field]} ${OP_LABELS[c.op]} ${v}`;
}
