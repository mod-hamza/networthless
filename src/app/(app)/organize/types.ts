import type { listCategoryTree } from "@/server/services/categories";
import type { listPayees } from "@/server/services/payees";
import type { listTags } from "@/server/services/tags";

export type CategoryNode = Awaited<ReturnType<typeof listCategoryTree>>[number];
export type TagNode = Awaited<ReturnType<typeof listTags>>[number];
export type PayeeNode = Awaited<ReturnType<typeof listPayees>>[number];

export type FlatCategory = {
  id: string;
  label: string;
  type: "expense" | "income";
  isSystem: boolean;
};

/** Select sentinel: Radix Select cannot use an empty string value. */
export const NONE = "__none__";

/** Flattens the category tree into one list. Subcategories read "Parent / Child". */
export function flattenCategories(nodes: CategoryNode[], parentLabel?: string): FlatCategory[] {
  return nodes.flatMap((n) => {
    const label = parentLabel ? `${parentLabel} / ${n.name}` : n.name;
    return [{ id: n.id, label, type: n.type, isSystem: n.isSystem }, ...flattenCategories(n.children, label)];
  });
}
