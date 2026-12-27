"use client";

import type { KeyboardEvent } from "react";
import type { TemplateView } from "@/server/services/templates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  templates: TemplateView[];
  busy: boolean;
  onUse: (template: TemplateView) => void;
  saveOpen: boolean;
  onToggleSave: () => void;
  saveName: string;
  onSaveNameChange: (name: string) => void;
  onSave: () => void;
  canSave: boolean;
};

export function TemplateRow({
  templates,
  busy,
  onUse,
  saveOpen,
  onToggleSave,
  saveName,
  onSaveNameChange,
  onSave,
  canSave,
}: Props) {
  function onNameKey(e: KeyboardEvent<HTMLInputElement>) {
    // Inside the quick-add form: Enter saves the template instead of submitting the expense.
    if (e.key === "Enter") {
      e.preventDefault();
      onSave();
    }
  }

  return (
    <section aria-label="Templates" className="grid gap-2 px-4">
      {templates.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {templates.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onUse(t)}
                className="rounded-full border bg-background px-3 py-1 text-sm hover:bg-secondary disabled:opacity-50"
              >
                {t.name}
              </button>
            </li>
          ))}
        </ul>
      )}

      {saveOpen ? (
        <div className="flex gap-2">
          <Input
            aria-label="Template name"
            placeholder="Template name, e.g. Usual coffee"
            value={saveName}
            maxLength={60}
            onChange={(e) => onSaveNameChange(e.target.value)}
            onKeyDown={onNameKey}
          />
          <Button type="button" variant="secondary" disabled={busy || !canSave} onClick={onSave}>
            Save
          </Button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onToggleSave}
          disabled={!canSave}
          className="justify-self-start text-sm text-muted-foreground underline-offset-4 hover:underline disabled:opacity-50"
        >
          Save as template
        </button>
      )}
    </section>
  );
}
