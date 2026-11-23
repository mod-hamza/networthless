"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import {
  applyStarterTemplate,
  archiveCategory,
  createCategory,
  mergeCategories,
  reorderCategories,
  updateCategory,
} from "@/server/services/categories";
import { addPayeeAlias, mergePayees, removePayeeAlias, updatePayee } from "@/server/services/payees";
import { createTag, deleteTag, mergeTags, renameTag, setTagColor } from "@/server/services/tags";

export type ActionResult = { ok: true } | { ok: false; error: string };

async function run(fn: (ctx: Awaited<ReturnType<typeof getContext>>) => Promise<unknown>): Promise<ActionResult> {
  try {
    const ctx = await getContext();
    await fn(ctx);
    revalidatePath("/organize");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

// Categories

export async function createCategoryAction(input: {
  name: string;
  parentId?: string | null;
  type?: "expense" | "income";
  color?: string | null;
  icon?: string | null;
}) {
  return run((ctx) => createCategory(ctx, input));
}

export async function updateCategoryAction(input: { id: string; name?: string; color?: string | null; icon?: string | null }) {
  return run((ctx) => updateCategory(ctx, input));
}

export async function archiveCategoryAction(id: string) {
  return run((ctx) => archiveCategory(ctx, { id }));
}

export async function reorderCategoriesAction(ids: string[]) {
  return run((ctx) => reorderCategories(ctx, { ids }));
}

export async function mergeCategoriesAction(sourceId: string, targetId: string) {
  return run((ctx) => mergeCategories(ctx, { sourceId, targetId }));
}

export async function applyStarterTemplateAction() {
  return run((ctx) => applyStarterTemplate(ctx, {}));
}

// Tags

export async function createTagAction(input: { name: string; color?: string | null }) {
  return run((ctx) => createTag(ctx, input));
}

export async function renameTagAction(id: string, name: string) {
  return run((ctx) => renameTag(ctx, { id, name }));
}

export async function setTagColorAction(id: string, color: string | null) {
  return run((ctx) => setTagColor(ctx, { id, color }));
}

export async function mergeTagsAction(sourceId: string, targetId: string) {
  return run((ctx) => mergeTags(ctx, { sourceId, targetId }));
}

export async function deleteTagAction(id: string) {
  return run((ctx) => deleteTag(ctx, { id }));
}

// Payees

export async function updatePayeeDefaultCategoryAction(id: string, defaultCategoryId: string | null) {
  return run((ctx) => updatePayee(ctx, { id, defaultCategoryId }));
}

export async function addPayeeAliasAction(payeeId: string, alias: string) {
  return run((ctx) => addPayeeAlias(ctx, { payeeId, alias }));
}

export async function removePayeeAliasAction(aliasId: string) {
  return run((ctx) => removePayeeAlias(ctx, { aliasId }));
}

export async function mergePayeesAction(sourceId: string, targetId: string) {
  return run((ctx) => mergePayees(ctx, { sourceId, targetId }));
}
