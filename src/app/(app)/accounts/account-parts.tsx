import { Money } from "@/components/money";
import { Progress } from "@/components/ui/progress";

/** Server-safe presentational pieces shared by /accounts and /accounts/[id]. */

export type Base = { code: string; decimals: number };

/** Account-currency amount with base-currency amount underneath. */
export function Amounts({
  label,
  minor,
  currency,
  decimals,
  baseMinor,
  base,
}: {
  label: string;
  minor: string;
  currency: string;
  decimals: number;
  baseMinor: string | null;
  base: Base;
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <Money minor={minor} currency={currency} decimals={decimals} className="block truncate font-medium" />
      <p className="text-xs text-muted-foreground">
        {baseMinor === null ? (
          "No rate to base"
        ) : (
          <Money minor={baseMinor} currency={base.code} decimals={base.decimals} />
        )}
      </p>
    </div>
  );
}

export function UtilizationBar({ pct, limit, currency, decimals }: { pct: number; limit: string; currency: string; decimals: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span>{pct.toFixed(0)}% used</span>
        <span>
          Limit <Money minor={limit} currency={currency} decimals={decimals} />
        </span>
      </div>
      <Progress value={pct} />
    </div>
  );
}
