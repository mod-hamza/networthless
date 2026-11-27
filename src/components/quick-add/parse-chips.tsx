"use client";

import { Badge } from "@/components/ui/badge";
import type { QuickAddResult } from "@/lib/parse/quick-add";

/** Live read-back of what the text parser understood. */
export function ParseChips({ parsed }: { parsed: QuickAddResult | null }) {
  if (!parsed) return null;
  const chips: string[] = [];
  if (parsed.amount) chips.push(parsed.currency ? `${parsed.amount} ${parsed.currency}` : parsed.amount);
  if (parsed.type === "income") chips.push("income");
  if (parsed.date) chips.push(parsed.date);
  if (parsed.payee) chips.push(`@${parsed.payee}`);
  for (const tag of parsed.tags) chips.push(`#${tag}`);
  if (chips.length === 0) return null;

  return (
    <ul aria-label="Understood as" className="flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <li key={chip}>
          <Badge variant="secondary" className="font-normal">
            {chip}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
