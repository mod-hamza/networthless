"use client";

import { useEffect, useState } from "react";
import { format } from "@/lib/money";
import { cn } from "@/lib/utils";
import { usePrivacy } from "@/stores/privacy";

/** Rehydrate the persisted privacy flag once on the client. Safe to call from several components. */
export function useHydratedPrivacy(): { hydrated: boolean; hidden: boolean } {
  const hidden = usePrivacy((s) => s.hidden);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    void Promise.resolve(usePrivacy.persist.rehydrate()).then(() => setHydrated(true));
  }, []);
  return { hydrated, hidden };
}

/**
 * The only way UI renders an amount. Pass minor units (as string, number or bigint) plus currency + decimals.
 * Masks as dots when privacy mode is on (and before hydration, so nothing leaks on first paint).
 */
export function Money({
  minor,
  currency,
  decimals,
  className,
  signed = false,
}: {
  minor: string | number | bigint;
  currency: string;
  decimals: number;
  className?: string;
  signed?: boolean;
}) {
  const { hydrated, hidden } = useHydratedPrivacy();
  const masked = !hydrated || hidden;
  return (
    <span className={cn("num whitespace-nowrap tabular-nums", className)} suppressHydrationWarning>
      <span key={masked ? "m" : "v"} className={hydrated ? "nw-money-swap" : undefined}>
        {masked ? "••••" : format(minor, { code: currency, decimals }, { signDisplay: signed ? "exceptZero" : "auto" })}
      </span>
    </span>
  );
}
