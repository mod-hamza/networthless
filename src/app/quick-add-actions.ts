"use server";

import { getContext } from "@/server/auth/session";
import { AppError, ValidationError } from "@/server/errors";
import type { Context } from "@/server/context";
import { toMinor } from "@/lib/money";
import type { ApprovalPayload } from "@/components/agent/types";
import { runAgent } from "@/server/agent/runtime";
import { loadPolicy } from "@/server/agent/store";
import { getRun } from "@/server/services/agent-activity";
import { listPending } from "@/server/services/approvals";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { createTransaction } from "@/server/services/transactions";
import {
  accountDecimals,
  createTemplate,
  deleteTemplate,
  householdToday,
  listTemplates,
  useTemplate as applyTemplate,
  type TemplateView,
} from "@/server/services/templates";

const GENERIC_ERROR = "Something went wrong. Try again.";
const DECIMAL_RE = /^\d+(\.\d{1,18})?$/;

export type QuickAddAccount = { id: string; name: string; currency: string; type: string };
export type QuickAddCategory = { id: string; label: string; type: string };
export type QuickAddData = {
  today: string;
  accounts: QuickAddAccount[];
  categories: QuickAddCategory[];
  templates: TemplateView[];
};
export type QuickAddEntryType = "expense" | "income";

type CategoryNode = { id: string; name: string; type: string; children: CategoryNode[] };

/** Flat list with "Parent > Child" labels, depth-first, tree order kept. */
function flatten(nodes: CategoryNode[], prefix = "", out: QuickAddCategory[] = []): QuickAddCategory[] {
  for (const n of nodes) {
    const label = prefix ? `${prefix} > ${n.name}` : n.name;
    out.push({ id: n.id, label, type: n.type });
    flatten(n.children, label, out);
  }
  return out;
}

function messageFor(e: unknown): string {
  return e instanceof AppError ? e.message : GENERIC_ERROR;
}

/** Decimal text ("12.50", "1,200") to signed minor units. Expense negative, income positive. */
async function toSignedMinor(ctx: Context, accountId: string, amount: string, type: QuickAddEntryType): Promise<bigint> {
  const clean = amount.replace(/[,\s]/g, "");
  if (!DECIMAL_RE.test(clean)) throw new ValidationError("Enter an amount like 12.50");
  const decimals = await accountDecimals(ctx, { accountId });
  const minor = toMinor(clean, decimals);
  if (minor <= 0n) throw new ValidationError("Amount must be more than zero");
  return type === "expense" ? -minor : minor;
}

export async function loadQuickAddData(): Promise<{ data: QuickAddData } | { error: string }> {
  const ctx = await getContext();
  try {
    const [accounts, tree, templates, today] = await Promise.all([
      listAccounts(ctx, {}),
      listCategoryTree(ctx, {}),
      listTemplates(ctx, {}),
      householdToday(ctx, {}),
    ]);
    return {
      data: {
        today,
        accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type })),
        categories: flatten(tree),
        templates,
      },
    };
  } catch (e) {
    return { error: messageFor(e) };
  }
}

export type SubmitQuickAddInput = {
  accountId: string;
  /** Positive decimal text in the account currency. */
  amount: string;
  type: QuickAddEntryType;
  date: string;
  categoryId?: string | null;
  payeeName?: string;
  /** From #tags in the quick-add text; created when missing. */
  tagNames?: string[];
};

export async function submitQuickAdd(input: SubmitQuickAddInput): Promise<{ id: string } | { error: string }> {
  const ctx = await getContext();
  try {
    const amount = await toSignedMinor(ctx, input.accountId, input.amount, input.type);
    const row = await createTransaction(ctx, {
      accountId: input.accountId,
      date: input.date,
      amount,
      type: input.type,
      categoryId: input.categoryId || null,
      payeeName: input.payeeName?.trim() || undefined,
      tagNames: input.tagNames?.length ? input.tagNames : undefined,
    });
    return { id: row.id };
  } catch (e) {
    return { error: messageFor(e) };
  }
}

export type SaveTemplateInput = {
  name: string;
  amount: string;
  type: QuickAddEntryType;
  accountId: string;
  categoryId?: string | null;
  payeeName?: string;
};

export async function createTemplateAction(input: SaveTemplateInput): Promise<{ template: TemplateView } | { error: string }> {
  const ctx = await getContext();
  try {
    const amount = await toSignedMinor(ctx, input.accountId, input.amount, input.type);
    const template = await createTemplate(ctx, {
      name: input.name,
      amount,
      accountId: input.accountId,
      categoryId: input.categoryId || null,
      payeeName: input.payeeName?.trim() || undefined,
    });
    return { template };
  } catch (e) {
    return { error: messageFor(e) };
  }
}

export async function applyTemplateAction(input: {
  templateId: string;
  date?: string;
}): Promise<{ id: string } | { error: string }> {
  const ctx = await getContext();
  try {
    const row = await applyTemplate(ctx, { templateId: input.templateId, date: input.date });
    return { id: row.id };
  } catch (e) {
    return { error: messageFor(e) };
  }
}

export async function deleteTemplateAction(id: string): Promise<{ id: string } | { error: string }> {
  const ctx = await getContext();
  try {
    return await deleteTemplate(ctx, { id });
  } catch (e) {
    return { error: messageFor(e) };
  }
}

/* ---------------------------------------------------------------- */
/* Natural-language entry through the agent (PRD 9.7)                 */
/* ---------------------------------------------------------------- */

export type AgentEntryResult =
  | { preview: { id: string; summary: string; expiresAt: string | null; payload: ApprovalPayload | undefined } }
  | { saved: true; message: string }
  | { error: string };

/**
 * Ask the agent to parse free text into one transaction. Creates are `ask` by default, so the usual
 * result is a pending approval, returned as a preview card. Confirm with `confirmAgentEntry`.
 */
export async function askAgentEntry(text: string, source: "web" | "voice" = "web"): Promise<AgentEntryResult> {
  const ctx = await getContext();
  const entry = text.trim().slice(0, 500);
  if (!entry) return { error: "Type something first." };
  try {
    const policy = await loadPolicy(ctx.householdId);
    if (!policy.masterEnabled || !policy.nlEntryEnabled) return { error: "Agent entry is off. Turn it on in Settings > Agent." };
    const prompt = [
      "Quick-add entry. Parse the text below into exactly ONE transaction and call createTransaction once with a one-sentence rationale.",
      "Resolve relative dates against today's date. Look up the account, category or payee only if you must, with the read tools. Do nothing else and do not ask follow-up questions.",
      "If the text is not a single transaction, reply in one short sentence and call no write tool.",
      `Entry: ${JSON.stringify(entry)}`,
    ].join("\n");
    const result = await runAgent({ ctx, prompt, source });
    const approvalId = result.approvalIds[0];
    if (approvalId) {
      const row = (await listPending(ctx)).find((r) => r.id === approvalId);
      if (row) {
        return {
          preview: { id: row.id, summary: row.summary, expiresAt: new Date(row.expiresAt).toISOString(), payload: JSON.parse(JSON.stringify(row.payload)) as ApprovalPayload },
        };
      }
    }
    if (result.status === "failed") return { error: result.error ? "The agent could not read that. Try again, or use the form." : GENERIC_ERROR };
    if (result.status === "completed") {
      const detail = await getRun(ctx, { id: result.runId });
      if (detail.toolCalls.some((t) => t.tool === "createTransaction" && t.isWrite && !t.error)) return { saved: true, message: "Saved" };
    }
    return { error: result.answer || "The agent did not make a transaction from that. Use the form instead." };
  } catch (e) {
    return { error: messageFor(e) };
  }
}
