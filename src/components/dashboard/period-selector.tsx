"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PERIODS, type PeriodValue } from "./period";

/** Global dashboard filter, kept in the URL (?period=). */
export function PeriodSelector({ value }: { value: PeriodValue }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();

  return (
    <Select
      value={value}
      onValueChange={(v) => {
        const q = new URLSearchParams(params.toString());
        q.set("period", v);
        start(() => router.replace(`${pathname}?${q.toString()}`, { scroll: false }));
      }}
    >
      <SelectTrigger className="w-40" aria-label="Period" aria-busy={pending}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PERIODS.map((p) => (
          <SelectItem key={p.value} value={p.value}>
            {p.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
