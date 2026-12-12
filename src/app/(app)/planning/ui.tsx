"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { toMinor } from "@/lib/money";
import { cn } from "@/lib/utils";

export function Field({ id, label, hint, className, children }: { id: string; label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("space-y-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** "12.50" to minor-unit string. null when blank or not a number. */
export function parseMinor(text: string, decimals: number): string | null {
  if (text.trim() === "") return null;
  try {
    return toMinor(text.trim(), decimals).toString();
  } catch {
    return null;
  }
}

export function fmtDate(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

export function monthsText(n: number | null): string {
  if (n === null) return "Never";
  const y = Math.floor(n / 12);
  const m = n % 12;
  return [y ? `${y} yr` : "", m || !y ? `${m} mo` : ""].filter(Boolean).join(" ");
}

export const HORIZONS = [3, 6, 12] as const;
export type Horizon = (typeof HORIZONS)[number];
