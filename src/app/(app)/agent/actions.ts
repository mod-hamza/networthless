"use server";

import { revalidatePath } from "next/cache";
import { getContext, getContextOrNull } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { AGENT_RUN_STATUSES, AGENT_SOURCES } from "@/db/schema/agent";
import { getAgentSettings } from "@/server/services/agent-settings";
import { getRun, listRuns, rollbackChangeSet, rollbackRecord } from "@/server/services/agent-activity";
import { approve, listPending, reject } from "@/server/services/approvals";
import type { ApprovalRowData, RollbackOutcome, RunDetailData, RunRowData } from "@/components/agent/types";

const GENERIC = "Something went wrong. Try again.";
const msg = (e: unknown) => (e instanceof AppError ? e.message : GENERIC);
/** Dates become ISO strings, bigint becomes string. */
function plain<T>(v: unknown): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) as T;
}

export type AgentStatus = { masterEnabled: boolean; nlEntryEnabled: boolean };

/** Cheap status for the launcher and quick-add. Off when signed out or on any error. */
export async function agentStatusAction(): Promise<AgentStatus> {
  try {
    const ctx = await getContextOrNull();
    if (!ctx) return { masterEnabled: false, nlEntryEnabled: false };
    const s = await getAgentSettings(ctx, {});
    return { masterEnabled: s.masterEnabled, nlEntryEnabled: s.nlEntryEnabled };
  } catch {
    return { masterEnabled: false, nlEntryEnabled: false };
  }
}

export async function approveAction(id: string): Promise<{ ok: boolean; error?: string }> {
  const ctx = await getContext();
  try {
    const r = await approve(ctx, id);
    revalidatePath("/agent");
    return r.ok ? { ok: true } : { ok: false, error: r.error ?? GENERIC };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function rejectAction(id: string): Promise<{ ok: boolean; error?: string }> {
  const ctx = await getContext();
  try {
    await reject(ctx, id);
    revalidatePath("/agent");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function listApprovalsAction(): Promise<{ rows: ApprovalRowData[] } | { error: string }> {
  const ctx = await getContext();
  try {
    return { rows: plain<ApprovalRowData[]>(await listPending(ctx)) };
  } catch (e) {
    return { error: msg(e) };
  }
}

export type RunFilter = { source?: string; status?: string; offset?: number };

export async function listRunsAction(f: RunFilter): Promise<{ rows: RunRowData[] } | { error: string }> {
  const ctx = await getContext();
  try {
    const source = AGENT_SOURCES.find((s) => s === f.source);
    const status = AGENT_RUN_STATUSES.find((s) => s === f.status);
    const rows = await listRuns(ctx, { source, status, limit: 50, offset: f.offset ?? 0 });
    return { rows: plain<RunRowData[]>(rows) };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function getRunAction(id: string): Promise<{ detail: RunDetailData } | { error: string }> {
  const ctx = await getContext();
  try {
    return { detail: plain<RunDetailData>(await getRun(ctx, { id })) };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function rollbackSetAction(input: { id: string; force?: boolean; skip?: string[] }): Promise<{ outcome: RollbackOutcome } | { error: string }> {
  const ctx = await getContext();
  try {
    const r = await rollbackChangeSet(ctx, input);
    revalidatePath("/agent");
    return { outcome: plain<RollbackOutcome>(r) };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function rollbackRecordAction(input: { id: string; force?: boolean }): Promise<{ outcome: RollbackOutcome } | { error: string }> {
  const ctx = await getContext();
  try {
    const r = await rollbackRecord(ctx, input);
    revalidatePath("/agent");
    return { outcome: plain<RollbackOutcome>(r) };
  } catch (e) {
    return { error: msg(e) };
  }
}
