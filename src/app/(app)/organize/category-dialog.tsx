"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { createCategoryAction, updateCategoryAction } from "./actions";
import { ColorField } from "./color-field";
import { notify } from "./notify";
import { NONE } from "./types";

type ParentOption = { id: string; name: string };

export function CategoryDialog({
  open,
  onOpenChange,
  mode,
  type,
  parentOptions,
  defaultParentId,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  type: "expense" | "income";
  parentOptions: ParentOption[];
  defaultParentId?: string | null;
  initial?: { id: string; name: string; color: string | null; icon: string | null };
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <CategoryForm
            mode={mode}
            type={type}
            parentOptions={parentOptions}
            defaultParentId={defaultParentId ?? null}
            initial={initial}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CategoryForm({
  mode,
  type,
  parentOptions,
  defaultParentId,
  initial,
  onDone,
}: {
  mode: "create" | "edit";
  type: "expense" | "income";
  parentOptions: ParentOption[];
  defaultParentId: string | null;
  initial?: { id: string; name: string; color: string | null; icon: string | null };
  onDone: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState<string | null>(initial ? initial.color : "#64748b");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  const [parentId, setParentId] = useState(defaultParentId ?? NONE);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    const iconValue = icon.trim() || null;
    let ok: boolean;
    if (mode === "edit" && initial) {
      ok = await notify(
        updateCategoryAction({ id: initial.id, name: name.trim(), color, icon: iconValue }),
        "Category saved",
      );
    } else {
      ok = await notify(
        createCategoryAction({
          name: name.trim(),
          parentId: parentId === NONE ? null : parentId,
          type,
          color,
          icon: iconValue,
        }),
        "Category added",
      );
    }
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{mode === "edit" ? "Edit category" : "Add category"}</DialogTitle>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="cat-name">Name</Label>
        <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      </div>
      {mode === "create" ? (
        <div className="space-y-2">
          <Label>Parent</Label>
          <Select value={parentId} onValueChange={setParentId}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>None (top level)</SelectItem>
              {parentOptions.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="cat-icon">Icon (optional lucide name or text)</Label>
        <Input id="cat-icon" value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={40} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="cat-color">Color</Label>
        <ColorField id="cat-color" value={color} onChange={setColor} />
      </div>
      <DialogFooter>
        <Button type="submit" disabled={busy || !name.trim()}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
