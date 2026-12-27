"use client";

import type { ReactNode } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useCountUp } from "@/hooks/use-count-up";
import { cn } from "@/lib/utils";

/**
 * Count-up stat. `value` is a plain number for display (counts, percents), NOT money.
 * Set `sensitive` when the number reveals an amount: it is masked in privacy mode.
 * For money use <Money/> as `children` instead of `value`.
 */
export function StatCard({
  label,
  value,
  format = (n) => Math.round(n).toLocaleString(),
  sensitive = false,
  hint,
  children,
  className,
}: {
  label: string;
  value?: number;
  format?: (n: number) => string;
  sensitive?: boolean;
  hint?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const { hydrated, hidden } = useHydratedPrivacy();
  const n = useCountUp(value ?? 0);
  const masked = sensitive && (!hydrated || hidden);
  return (
    <Card className={cn("gap-1", className)}>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="num text-2xl font-semibold">
          {children ?? (masked ? "••••" : format(n))}
        </CardTitle>
      </CardHeader>
      {hint ? <CardContent className="text-sm text-muted-foreground">{hint}</CardContent> : null}
    </Card>
  );
}
