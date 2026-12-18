"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Mirrors CONFIDENCE_OK in the receipts service: below this a field is highlighted and blocks batch confirm. */
export const CONFIDENCE_OK = 0.9;
export const BATCH_FIELDS = ["merchant", "date", "amount", "currency", "category"] as const;

export type Confidence = Record<(typeof BATCH_FIELDS)[number] | "account", number> | null;

export function isBatchReady(c: Confidence): boolean {
  return !!c && BATCH_FIELDS.every((f) => c[f] >= CONFIDENCE_OK);
}

/** Labelled field. A value under CONFIDENCE_OK gets an amber ring and a tooltip with the confidence. */
export function ConfidenceField({
  label,
  htmlFor,
  confidence,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  confidence: number | null;
  children: ReactNode;
  className?: string;
}) {
  const low = confidence !== null && confidence < CONFIDENCE_OK;
  const body = (
    <div className={cn("rounded-md", low && "ring-2 ring-amber-500/70")} data-low-confidence={low || undefined}>
      {children}
    </div>
  );
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {low ? (
        <Tooltip>
          <TooltipTrigger asChild>{body}</TooltipTrigger>
          <TooltipContent>Low confidence: {Math.round((confidence ?? 0) * 100)}%. Check this one.</TooltipContent>
        </Tooltip>
      ) : (
        body
      )}
    </div>
  );
}
