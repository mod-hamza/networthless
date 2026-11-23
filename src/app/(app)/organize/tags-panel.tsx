"use client";

import { GitMerge, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { StaggerList } from "@/components/motion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createTagAction,
  deleteTagAction,
  mergeTagsAction,
  renameTagAction,
  setTagColorAction,
} from "./actions";
import { ColorField } from "./color-field";
import { ConfirmDialog } from "./confirm-dialog";
import { MergeDialog } from "./merge-dialog";
import { notify } from "./notify";
import type { TagNode } from "./types";

export function TagsPanel({ tags }: { tags: TagNode[] }) {
  const [edit, setEdit] = useState<TagNode | null>(null);
  const [merge, setMerge] = useState<TagNode | null>(null);
  const [remove, setRemove] = useState<TagNode | null>(null);

  return (
    <div className="space-y-4">
      <CreateTagCard />

      <Card>
        <CardHeader>
          <CardTitle>All tags</CardTitle>
          <CardDescription>Use as many as you like per transaction.</CardDescription>
        </CardHeader>
        <CardContent>
          {tags.length === 0 ? (
            <EmptyState anim="coin-drop" title="No tags yet. Tags are optional, like most things." />
          ) : (
            <StaggerList className="space-y-1">
              {tags.map((tag) => (
                <div key={tag.id} className="flex flex-wrap items-center gap-2 rounded-md px-2 py-1">
                  <span
                    aria-hidden
                    className="size-3 shrink-0 rounded-full border border-border"
                    style={tag.color ? { backgroundColor: tag.color } : undefined}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{tag.name}</span>
                  <Badge variant="secondary" title="Transactions using this tag">
                    {tag.usageCount}
                  </Badge>
                  <div className="flex items-center gap-0.5">
                    <Button variant="ghost" size="icon" aria-label={`Edit ${tag.name}`} onClick={() => setEdit(tag)}>
                      <Pencil />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={`Merge ${tag.name}`} onClick={() => setMerge(tag)}>
                      <GitMerge />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={`Delete ${tag.name}`} onClick={() => setRemove(tag)}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              ))}
            </StaggerList>
          )}
        </CardContent>
      </Card>

      <TagEditDialog tag={edit} onClose={() => setEdit(null)} />
      <MergeDialog
        open={merge !== null}
        onOpenChange={(o) => !o && setMerge(null)}
        source={merge ? { id: merge.id, name: merge.name } : null}
        noun="tag"
        options={tags.filter((t) => t.id !== merge?.id).map((t) => ({ id: t.id, name: t.name }))}
        onMerge={mergeTagsAction}
      />
      <ConfirmDialog
        open={remove !== null}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`Delete ${remove?.name ?? "tag"}?`}
        description="The tag leaves lists and filters. Transactions are not edited."
        actionLabel="Delete"
        onConfirm={async () => {
          if (!remove) return false;
          return notify(deleteTagAction(remove.id), "Tag deleted");
        }}
      />
    </div>
  );
}

function CreateTagCard() {
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    const ok = await notify(createTagAction({ name: name.trim(), color }), "Tag added");
    setBusy(false);
    if (ok) {
      setName("");
      setColor(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>New tag</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="tag-name">Name</Label>
            <Input id="tag-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="tag-color">Color (optional)</Label>
            <ColorField id="tag-color" value={color} onChange={setColor} />
          </div>
          <Button type="submit" disabled={busy || !name.trim()}>
            <Plus />
            Add tag
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Rename and recolor. Mounted only while a tag is being edited, so fields reset each time. */
function TagEditDialog({ tag, onClose }: { tag: TagNode | null; onClose: () => void }) {
  return (
    <Dialog open={tag !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {tag ? <TagEditForm tag={tag} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TagEditForm({ tag, onDone }: { tag: TagNode; onDone: () => void }) {
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState<string | null>(tag.color);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    let ok = true;
    if (name.trim() !== tag.name) ok = await notify(renameTagAction(tag.id, name.trim()));
    if (ok && color !== tag.color) ok = await notify(setTagColorAction(tag.id, color));
    setBusy(false);
    if (ok) {
      toast.success("Tag saved");
      onDone();
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Edit tag</DialogTitle>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="edit-tag-name">Name</Label>
        <Input id="edit-tag-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="edit-tag-color">Color</Label>
        <ColorField id="edit-tag-color" value={color} onChange={setColor} />
      </div>
      <DialogFooter>
        <Button type="submit" disabled={busy || !name.trim()}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
