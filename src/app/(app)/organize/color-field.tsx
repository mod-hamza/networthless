"use client";

import { Button } from "@/components/ui/button";

const FALLBACK = "#94a3b8";

/** Native color input with an explicit "No color" state. */
export function ColorField({
  id,
  value,
  onChange,
}: {
  id?: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="color"
        aria-label="Color"
        value={value ?? FALLBACK}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
      />
      <span className="text-sm text-muted-foreground">{value ?? "No color"}</span>
      {value ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
          Clear
        </Button>
      ) : null}
    </div>
  );
}
