import { db } from "@/db";
import { currency as currencyTable } from "@/db/schema/money";
import { fromMinor, toMinor } from "@/lib/money";
import { todayInTz } from "@/lib/dates";
import { runAgent, toAgentCtx } from "../agent/runtime";
import { loadPolicy } from "../agent/store";
import { getOcrProvider } from "../ai/ocr";
import { NoProviderError } from "../ai/registry";
import { getSttProvider } from "../ai/stt";
import type { Context } from "../context";
import { AppError } from "../errors";
import { runLoggedTool } from "../mcp/exec";
import { getAccountBalances, listAccounts, netWorth } from "../services/accounts";
import { approve, listPending, reject } from "../services/approvals";
import { uploadAttachment } from "../services/attachments";
import { getBudgetStatus, listBudgets } from "../services/budgets";
import { getHousehold } from "../services/household";
import { listTags } from "../services/tags";
import { confirmLink, resolveChat } from "../services/telegram-link";
import { createTransaction, listTransactions } from "../services/transactions";
import { parseQuickAdd } from "./parse";
import type { TgButton } from "./send";

/* ---------------------------------------------------------------- */
/* Narrow shapes so handlers can be tested without grammY or network */
/* ---------------------------------------------------------------- */

export type TgMessage = {
  chatId: string;
  chatType: string;
  username?: string | null;
  text?: string;
  hasVoice?: boolean;
  hasPhoto?: boolean;
  reply(text: string, buttons?: TgButton[][]): Promise<unknown>;
  download?(): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }>;
};

export type TgCallback = {
  chatId: string;
  chatType: string;
  data: string;
  /** Toast shown on the button press. */
  answer(text: string): Promise<unknown>;
  /** Replaces the card text and drops its buttons. */
  finish?(text: string): Promise<unknown>;
};

export const NOT_LINKED = "Not linked.";
export const AGENT_OFF = "Agent is off.";
export const WEB_ONLY = "This one needs the web UI. Open Agent > Approvals in the app.";

/* ---------------------------------------------------------------- */
/* small helpers                                                     */
/* ---------------------------------------------------------------- */

const LINK_ATTEMPTS = 5;
const LINK_WINDOW_MS = 10 * 60_000;
const g = globalThis as unknown as { __nwTgAttempts?: Map<string, number[]> };
const attempts = () => (g.__nwTgAttempts ??= new Map<string, number[]>());

/** Guess limiter per chat: 5 tries per 10 minutes. */
export function linkAttemptAllowed(chatId: string, now = Date.now()): boolean {
  const recent = (attempts().get(chatId) ?? []).filter((t) => now - t < LINK_WINDOW_MS);
  if (recent.length >= LINK_ATTEMPTS) {
    attempts().set(chatId, recent);
    return false;
  }
  attempts().set(chatId, [...recent, now]);
  return true;
}

async function decimalsOf(code: string): Promise<number> {
  const rows = await db.select({ code: currencyTable.code, decimals: currencyTable.decimals }).from(currencyTable);
  return rows.find((r) => r.code === code)?.decimals ?? 2;
}

async function money(minor: string | bigint, code: string): Promise<string> {
  const v = fromMinor(minor, await decimalsOf(code));
  return `${v} ${code}`;
}

function appLink(path: string): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return base ? `${base}${path}` : `the app (${path})`;
}

function errorText(e: unknown): string {
  if (e instanceof NoProviderError) return "No AI provider is set up for that. Configure one in Settings > Providers.";
  if (e instanceof AppError) {
    if (e.message === "Agent disabled") return AGENT_OFF;
    return e.message;
  }
  return "Something went wrong. Try again in the app.";
}

type Linked = { linkId: string; ctx: Context };

/** Gate shared by every command: private chat, linked, master switch on. Replies and returns null otherwise. */
async function gate(m: Pick<TgMessage, "chatId" | "chatType" | "reply">): Promise<Linked | null> {
  if (m.chatType !== "private") return null;
  const linked = await resolveChat(m.chatId);
  if (!linked) {
    await m.reply(NOT_LINKED);
    return null;
  }
  const policy = await loadPolicy(linked.ctx.householdId);
  if (!policy.masterEnabled) {
    await m.reply(AGENT_OFF);
    return null;
  }
  return linked;
}

/* ---------------------------------------------------------------- */
/* linking                                                           */
/* ---------------------------------------------------------------- */

export async function tryLink(m: TgMessage, code: string): Promise<boolean> {
  if (!linkAttemptAllowed(m.chatId)) {
    await m.reply(NOT_LINKED);
    return false;
  }
  const res = await confirmLink({ code, chatId: m.chatId, username: m.username ?? null });
  if (!res) {
    await m.reply(NOT_LINKED);
    return false;
  }
  await m.reply("Linked. Try /balance, /today, /budget or /add 12.50 coffee. I will ask before I change anything.");
  return true;
}

/* ---------------------------------------------------------------- */
/* approval cards                                                    */
/* ---------------------------------------------------------------- */

export async function sendApprovalCards(m: Pick<TgMessage, "reply">, ctx: Context, ids: string[]) {
  if (ids.length === 0) return;
  const pending = await listPending(ctx);
  for (const id of ids) {
    const ap = pending.find((p) => p.id === id);
    if (!ap) continue;
    const payload = ap.payload as { reason?: string; preview?: { proposed?: unknown }; rationale?: string | null };
    const proposed = JSON.stringify(payload.preview?.proposed ?? {}).slice(0, 600);
    const lines = [ap.summary, payload.rationale ? `Why: ${payload.rationale}` : "", proposed !== "{}" ? proposed : ""].filter(Boolean);
    if (payload.reason === "bulk") {
      await m.reply(`${lines.join("\n")}\n\n${WEB_ONLY}`);
      continue;
    }
    await m.reply(lines.join("\n"), [[{ text: "Approve", data: `ap:a:${id}` }, { text: "Reject", data: `ap:r:${id}` }]]);
  }
}

export async function handleCallback(cb: TgCallback): Promise<void> {
  if (cb.chatType !== "private") return;
  const linked = await resolveChat(cb.chatId);
  if (!linked) {
    await cb.answer(NOT_LINKED);
    return;
  }
  const policy = await loadPolicy(linked.ctx.householdId);
  if (!policy.masterEnabled) {
    await cb.answer(AGENT_OFF);
    return;
  }
  const mt = /^ap:([ar]):([0-9a-f-]{36})$/.exec(cb.data);
  if (!mt) {
    await cb.answer("Unknown action.");
    return;
  }
  const [, verb, id] = mt;
  try {
    // Household-scoped lookup: another household's approval is simply not found.
    const ap = (await listPending(linked.ctx)).find((p) => p.id === id);
    if (!ap) {
      await cb.answer("Approval not found or already decided.");
      return;
    }
    const reason = (ap.payload as { reason?: string }).reason;
    if (reason === "bulk") {
      await cb.answer(WEB_ONLY);
      return;
    }
    if (verb === "r") {
      await reject(linked.ctx, id!, "telegram");
      await cb.answer("Rejected.");
      await cb.finish?.(`${ap.summary}\n\nRejected.`);
      return;
    }
    const res = await approve(linked.ctx, id!, "telegram");
    const done = res.ok ? "Approved and done." : `Approved, but it failed: ${res.error ?? "unknown error"}`;
    await cb.answer(done);
    await cb.finish?.(`${ap.summary}\n\n${done}`);
  } catch (e) {
    await cb.answer(errorText(e));
  }
}

/* ---------------------------------------------------------------- */
/* agent turns                                                       */
/* ---------------------------------------------------------------- */

async function agentTurn(m: TgMessage, linked: Linked, prompt: string) {
  try {
    const res = await runAgent({ ctx: linked.ctx, prompt, source: "telegram" });
    if (res.status === "failed") await m.reply(res.error ? errorText(new AppError("VALIDATION", res.error, 400)) : "The agent failed.");
    else if (res.answer) await m.reply(res.answer.slice(0, 3900));
    await sendApprovalCards(m, linked.ctx, res.approvalIds);
  } catch (e) {
    await m.reply(errorText(e));
  }
}

/* ---------------------------------------------------------------- */
/* commands                                                          */
/* ---------------------------------------------------------------- */

async function cmdBalance(m: TgMessage, linked: Linked) {
  const ctx = toAgentCtx(linked.ctx);
  const nw = await netWorth(ctx, {});
  const bal = await getAccountBalances(ctx, {});
  const baseDec = await decimalsOf(nw.baseCurrency);
  const lines = [`Net worth: ${fromMinor(nw.netWorth, baseDec)} ${nw.baseCurrency}`];
  for (const a of bal.accounts.slice(0, 12)) lines.push(`${a.name}: ${await money(a.availableMinor, a.currency)}`);
  if (bal.accounts.length > 12) lines.push(`...and ${bal.accounts.length - 12} more`);
  await m.reply(lines.join("\n"));
}

async function cmdToday(m: TgMessage, linked: Linked) {
  const ctx = toAgentCtx(linked.ctx);
  const h = await getHousehold(ctx, {});
  const today = todayInTz(h.timezone);
  const res = await listTransactions(ctx, { dateFrom: today, dateTo: today, limit: 15 });
  if (res.items.length === 0) {
    await m.reply("Nothing spent today. Suspiciously virtuous.");
    return;
  }
  const lines = [];
  for (const t of res.items) lines.push(`${t.payeeName ?? t.rawPayee ?? "(no payee)"}: ${await money(t.amount, t.currency)}`);
  if (res.total > res.items.length) lines.push(`...and ${res.total - res.items.length} more`);
  await m.reply(lines.join("\n"));
}

async function cmdBudget(m: TgMessage, linked: Linked) {
  const ctx = toAgentCtx(linked.ctx);
  const budgets = (await listBudgets(ctx, {})).slice(0, 3);
  if (budgets.length === 0) {
    await m.reply("No budgets yet.");
    return;
  }
  const lines: string[] = [];
  for (const b of budgets) {
    const s = await getBudgetStatus(ctx, { budgetId: b.id });
    const cur = s.budget.currency;
    lines.push(`${b.name} (${s.period.start} to ${s.period.end}): spent ${await money(s.overall.spent, cur)}, left ${await money(s.overall.available, cur)} (${s.overall.pct}%)`);
    const hot = [...s.categories].sort((a, b2) => Number(b2.pct) - Number(a.pct)).slice(0, 3);
    for (const c of hot) lines.push(`  ${c.name}: ${c.pct}%`);
  }
  await m.reply(lines.join("\n"));
}

async function cmdAdd(m: TgMessage, linked: Linked, text: string) {
  if (!text) {
    await m.reply("Usage: /add 12.50 coffee @Blue_Bottle #treat yesterday");
    return;
  }
  const policy = await loadPolicy(linked.ctx.householdId);
  if (policy.nlEntryEnabled) {
    await agentTurn(m, linked, `Add this transaction: ${text}`);
    return;
  }
  const ctx = toAgentCtx(linked.ctx);
  const h = await getHousehold(ctx, {});
  const parsed = parseQuickAdd(text, todayInTz(h.timezone));
  if (!parsed) {
    await m.reply("I could not find an amount. Try /add 12.50 coffee @Payee #tag today");
    return;
  }
  const accounts = (await listAccounts(ctx, {})).filter((a) => !a.archived);
  const lower = text.toLowerCase();
  const acct =
    accounts.find((a) => lower.includes(a.name.toLowerCase())) ??
    (parsed.currency ? accounts.find((a) => a.currency === parsed.currency) : undefined) ??
    accounts[0];
  if (!acct) {
    await m.reply("No account I can use. Add one in the app first.");
    return;
  }
  const minor = toMinor(parsed.amount, await decimalsOf(acct.currency));
  const tagRows = parsed.tags.length ? await listTags(ctx, {}) : [];
  const tagIds = tagRows.filter((t) => parsed.tags.includes(t.name.toLowerCase())).map((t) => t.id);
  const out = await runLoggedTool(
    linked.ctx,
    "createTransaction",
    {
      accountId: acct.id,
      date: parsed.date,
      amount: (parsed.income ? minor : -minor).toString(),
      payeeName: parsed.payee ?? undefined,
      notes: parsed.note ?? undefined,
      tagIds: tagIds.length ? tagIds : undefined,
      rationale: "Quick add from Telegram",
    },
    "telegram",
  );
  if (out.approvalId) {
    await sendApprovalCards(m, linked.ctx, [out.approvalId]);
    return;
  }
  await m.reply(out.isError ? out.text : `Added ${parsed.income ? "+" : "-"}${parsed.amount} ${acct.currency}${parsed.payee ? ` at ${parsed.payee}` : ""} on ${parsed.date}.`);
}

/* ---------------------------------------------------------------- */
/* entry points                                                      */
/* ---------------------------------------------------------------- */

export async function handleText(m: TgMessage): Promise<void> {
  if (m.chatType !== "private") return;
  const text = (m.text ?? "").trim();
  if (!text) return;

  const cmd = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
  const name = cmd?.[1]?.toLowerCase();
  const arg = (cmd?.[2] ?? "").trim();

  // Linking works before a chat is known.
  if (name === "start" && /^\d{6}$/.test(arg)) {
    await tryLink(m, arg);
    return;
  }
  if (!cmd && /^\d{6}$/.test(text) && !(await resolveChat(m.chatId))) {
    await tryLink(m, text);
    return;
  }

  const linked = await gate(m);
  if (!linked) return;

  try {
    switch (name) {
      case undefined:
        await agentTurn(m, linked, text);
        return;
      case "start":
        await m.reply("Linked already. Try /balance, /today, /budget or /add.");
        return;
      case "balance":
        return await cmdBalance(m, linked);
      case "today":
        return await cmdToday(m, linked);
      case "budget":
        return await cmdBudget(m, linked);
      case "add":
        return await cmdAdd(m, linked, arg);
      default:
        await m.reply("Commands: /balance /today /budget /add <text>");
    }
  } catch (e) {
    await m.reply(errorText(e));
  }
}

export async function handleVoice(m: TgMessage): Promise<void> {
  if (m.chatType !== "private") return;
  const linked = await gate(m);
  if (!linked) return;
  try {
    if (!m.download) throw new AppError("VALIDATION", "Could not fetch that audio", 400);
    const file = await m.download();
    const stt = await getSttProvider(linked.ctx.householdId);
    const { text } = await stt.transcribe({ audio: file.bytes, mimeType: file.mimeType, filename: file.filename });
    if (!text) {
      await m.reply("I could not hear anything in that.");
      return;
    }
    await m.reply(`Heard: "${text.slice(0, 500)}"`);
    await agentTurn(m, linked, text);
  } catch (e) {
    await m.reply(e instanceof NoProviderError ? "Voice notes need a speech-to-text provider. Configure one in Settings > Providers." : errorText(e));
  }
}

export async function handlePhoto(m: TgMessage): Promise<void> {
  if (m.chatType !== "private") return;
  const linked = await gate(m);
  if (!linked) return;
  const ctx = linked.ctx;
  try {
    if (!m.download) throw new AppError("VALIDATION", "Could not fetch that photo", 400);
    const file = await m.download();
    const ocr = await (await getOcrProvider(ctx.householdId)).extract({ householdId: ctx.householdId, image: file.bytes, mimeType: file.mimeType });
    if (!ocr.total) {
      await m.reply("I could not read a total from that receipt. Upload it in the app instead.");
      return;
    }
    // A receipt photo is the person's own input: it lands as a draft for the review queue, never as a posted transaction.
    const accounts = (await listAccounts(toAgentCtx(ctx), {})).filter((a) => !a.archived);
    const acct = (ocr.currency ? accounts.find((a) => a.currency === ocr.currency) : undefined) ?? accounts[0];
    if (!acct) {
      await m.reply("No account I can use. Add one in the app first.");
      return;
    }
    const h = await getHousehold(ctx, {});
    const minor = toMinor(ocr.total, await decimalsOf(acct.currency));
    const tx = await createTransaction(ctx, {
      accountId: acct.id,
      date: ocr.date ?? todayInTz(h.timezone),
      amount: -minor,
      status: "draft",
      payeeName: ocr.merchant ?? undefined,
      notes: "From a Telegram receipt photo",
    });
    await uploadAttachment(ctx, { transactionId: tx.id, filename: file.filename, bytes: Buffer.from(file.bytes), declaredType: file.mimeType });
    const mismatch = ocr.currency && ocr.currency !== acct.currency ? ` (receipt says ${ocr.currency}; check it)` : "";
    await m.reply(`Draft saved: ${ocr.merchant ?? "receipt"} ${ocr.total} ${acct.currency} on ${ocr.date ?? "today"}${mismatch}.\nReview it: ${appLink("/review")}`);
  } catch (e) {
    await m.reply(errorText(e));
  }
}
