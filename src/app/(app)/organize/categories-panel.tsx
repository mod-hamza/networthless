"use client";

import { Archive, ArrowDown, ArrowUp, GitMerge, Pencil, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { StaggerList } from "@/components/motion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { applyStarterTemplateAction, archiveCategoryAction, mergeCategoriesAction, reorderCategoriesAction } from "./actions";
import { CategoryDialog } from "./category-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { MergeDialog } from "./merge-dialog";
import { notify } from "./notify";
import { flattenCategories, type CategoryNode } from "./types";

type CategoryType = "expense" | "income";

const SECTIONS: { type: CategoryType; label: string; description: string }[] = [
  { type: "expense", label: "Expense", description: "Where the money goes." },
  { type: "income", label: "Income", description: "Where the money comes from." },
];

export function CategoriesPanel({ tree }: { tree: CategoryNode[] }) {
  const [add, setAdd] = useState<{ type: CategoryType; parentId: string | null } | null>(null);
  const [edit, setEdit] = useState<CategoryNode | null>(null);
  const [merge, setMerge] = useState<CategoryNode | null>(null);
  const [archive, setArchive] = useState<CategoryNode | null>(null);

  const flat = flattenCategories(tree);
  const rootsOf = (type: CategoryType) => tree.filter((n) => n.type === type);

  if (tree.length === 0) {
    return (
      <Card>
        <CardContent>
          <EmptyState
            anim="empty-wallet"
            title="No categories yet. Everything is miscellaneous."
            body="Start from the starter set, or add your own from scratch."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => void notify(applyStarterTemplateAction(), "Starter categories added")}>
                  <Sparkles />
                  Add starter categories
                </Button>
                <Button variant="outline" onClick={() => setAdd({ type: "expense", parentId: null })}>
                  <Plus />
                  Add category
                </Button>
              </div>
            }
          />
        </CardContent>
        <CategoryDialog
          open={add !== null}
          onOpenChange={(o) => !o && setAdd(null)}
          mode="create"
          type={add?.type ?? "expense"}
          parentOptions={[]}
          defaultParentId={null}
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {SECTIONS.map((section) => {
        const roots = rootsOf(section.type);
        return (
          <Card key={section.type}>
            <CardHeader className="flex-row items-center justify-between gap-2">
              <div className="min-w-0">
                <CardTitle>{section.label}</CardTitle>
                <CardDescription>{section.description}</CardDescription>
              </div>
              <Button size="sm" onClick={() => setAdd({ type: section.type, parentId: null })}>
                <Plus />
                Add
              </Button>
            </CardHeader>
            <CardContent>
              {roots.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing here yet.</p>
              ) : (
                <StaggerList className="space-y-1">
                  {roots.map((node, index) => (
                    <CategoryRow
                      key={node.id}
                      node={node}
                      siblings={roots}
                      index={index}
                      depth={0}
                      onAddChild={(parentId) => setAdd({ type: section.type, parentId })}
                      onEdit={setEdit}
                      onMerge={setMerge}
                      onArchive={setArchive}
                    />
                  ))}
                </StaggerList>
              )}
            </CardContent>
          </Card>
        );
      })}

      <CategoryDialog
        open={add !== null}
        onOpenChange={(o) => !o && setAdd(null)}
        mode="create"
        type={add?.type ?? "expense"}
        parentOptions={rootsOf(add?.type ?? "expense").map((n) => ({ id: n.id, name: n.name }))}
        defaultParentId={add?.parentId ?? null}
      />
      <CategoryDialog
        open={edit !== null}
        onOpenChange={(o) => !o && setEdit(null)}
        mode="edit"
        type={edit?.type ?? "expense"}
        parentOptions={[]}
        initial={edit ? { id: edit.id, name: edit.name, color: edit.color, icon: edit.icon } : undefined}
      />
      <MergeDialog
        open={merge !== null}
        onOpenChange={(o) => !o && setMerge(null)}
        source={merge ? { id: merge.id, name: merge.name } : null}
        noun="category"
        options={flat
          .filter((c) => merge !== null && c.type === merge.type && c.id !== merge.id)
          .map((c) => ({ id: c.id, name: c.label }))}
        onMerge={mergeCategoriesAction}
      />
      <ConfirmDialog
        open={archive !== null}
        onOpenChange={(o) => !o && setArchive(null)}
        title={`Archive ${archive?.name ?? "category"}?`}
        description="It leaves pickers and lists. Past transactions keep it. Subcategories are archived with it."
        actionLabel="Archive"
        onConfirm={async () => {
          if (!archive) return false;
          return notify(archiveCategoryAction(archive.id), "Category archived");
        }}
      />
    </div>
  );
}

function CategoryRow({
  node,
  siblings,
  index,
  depth,
  onAddChild,
  onEdit,
  onMerge,
  onArchive,
}: {
  node: CategoryNode;
  siblings: CategoryNode[];
  index: number;
  depth: number;
  onAddChild: (parentId: string) => void;
  onEdit: (node: CategoryNode) => void;
  onMerge: (node: CategoryNode) => void;
  onArchive: (node: CategoryNode) => void;
}) {
  function move(dir: -1 | 1) {
    const ids = siblings.map((s) => s.id);
    const j = index + dir;
    const a = ids[index];
    const b = ids[j];
    if (a === undefined || b === undefined) return;
    ids[index] = b;
    ids[j] = a;
    void notify(reorderCategoriesAction(ids));
  }

  return (
    <div>
      <div className={depth > 0 ? "ml-6 flex flex-wrap items-center gap-2 rounded-md px-2 py-1" : "flex flex-wrap items-center gap-2 rounded-md px-2 py-1"}>
        <span
          aria-hidden
          className="size-3 shrink-0 rounded-full border border-border"
          style={node.color ? { backgroundColor: node.color } : undefined}
        />
        {node.icon ? <span className="text-xs text-muted-foreground">{node.icon}</span> : null}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{node.name}</span>
        <Badge variant="secondary" title="Transactions using this category">
          {node.usageCount}
        </Badge>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon" aria-label={`Move ${node.name} up`} disabled={index === 0} onClick={() => move(-1)}>
            <ArrowUp />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Move ${node.name} down`}
            disabled={index === siblings.length - 1}
            onClick={() => move(1)}
          >
            <ArrowDown />
          </Button>
          {depth === 0 ? (
            <Button variant="ghost" size="icon" aria-label={`Add subcategory to ${node.name}`} onClick={() => onAddChild(node.id)}>
              <Plus />
            </Button>
          ) : null}
          <Button variant="ghost" size="icon" aria-label={`Edit ${node.name}`} onClick={() => onEdit(node)}>
            <Pencil />
          </Button>
          {node.isSystem ? null : (
            <>
              <Button variant="ghost" size="icon" aria-label={`Merge ${node.name}`} onClick={() => onMerge(node)}>
                <GitMerge />
              </Button>
              <Button variant="ghost" size="icon" aria-label={`Archive ${node.name}`} onClick={() => onArchive(node)}>
                <Archive />
              </Button>
            </>
          )}
        </div>
      </div>
      {node.children.map((child, j) => (
        <CategoryRow
          key={child.id}
          node={child}
          siblings={node.children}
          index={j}
          depth={depth + 1}
          onAddChild={onAddChild}
          onEdit={onEdit}
          onMerge={onMerge}
          onArchive={onArchive}
        />
      ))}
    </div>
  );
}
