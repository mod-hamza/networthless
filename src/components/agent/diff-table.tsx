"use client";

import { Money } from "@/components/money";
import { cn } from "@/lib/utils";

const ZERO_DEC = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX"]);
const THREE_DEC = new Set(["BHD", "KWD", "OMR", "JOD", "TND"]);
const decimalsOf = (code: string) => (ZERO_DEC.has(code) ? 0 : THREE_DEC.has(code) ? 3 : 2);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const HIDDEN = new Set(["id", "householdId", "createdAt", "updatedAt"]);

function sameValue(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Cell({ k, v, row }: { k: string; v: unknown; row: Obj | null }) {
  if (v === undefined) return <span className="text-muted-foreground">-</span>;
  if (v === null) return <span className="text-muted-foreground">none</span>;
  const currency = row && typeof row.currency === "string" ? row.currency : null;
  if (/amount|balance/i.test(k) && currency && (typeof v === "string" || typeof v === "number") && /^-?\d+$/.test(String(v))) {
    return <Money minor={String(v)} currency={currency} decimals={decimalsOf(currency)} />;
  }
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return <span className="break-words">{String(v)}</span>;
  return <code className="break-all text-xs">{JSON.stringify(v)}</code>;
}

/** Before/after table for an approval or a change record. `before` null means a new record. */
export function DiffTable({ before, after, className }: { before: unknown; after: unknown; className?: string }) {
  const b = isObj(before) ? before : null;
  const a = isObj(after) ? after : null;
  if (!a && !b) {
    return <p className="text-sm text-muted-foreground">No fields to show.</p>;
  }
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].filter((k) => !HIDDEN.has(k));
  const rows = keys;
  return (
    <div className={cn("overflow-x-auto rounded-md border", className)}>
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5 font-medium">Field</th>
            <th className="px-2 py-1.5 font-medium">Before</th>
            <th className="px-2 py-1.5 font-medium">After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => {
            const changed = !sameValue(b?.[k], a?.[k]);
            return (
              <tr key={k} className={cn("border-t", changed && "bg-primary/5")}>
                <td className="px-2 py-1.5 align-top font-mono text-xs text-muted-foreground">{k}</td>
                <td className="px-2 py-1.5 align-top">{b ? <Cell k={k} v={b[k]} row={b} /> : <span className="text-muted-foreground">new</span>}</td>
                <td className={cn("px-2 py-1.5 align-top", changed && "font-medium")}>{a ? <Cell k={k} v={a[k]} row={a} /> : <span className="text-muted-foreground">removed</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
