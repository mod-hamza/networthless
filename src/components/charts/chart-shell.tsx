"use client";

import { DownloadIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { downloadCsv, type ChartTable } from "./csv";

/**
 * Wraps a chart: accessible name, a visually hidden data table as the text alternative,
 * and an "Export CSV" button that exports the chart's own data client-side.
 */
export function ChartShell({
  ariaLabel,
  table,
  csv,
  csvName,
  toolbar,
  children,
}: {
  ariaLabel: string;
  table: ChartTable;
  /** Unmasked data for export. Defaults to the table. */
  csv?: ChartTable;
  csvName: string;
  toolbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div role="img" aria-label={ariaLabel} className="min-h-0 flex-1">
        {children}
      </div>
      <table className="sr-only">
        <caption>{table.caption}</caption>
        <thead>
          <tr>
            {table.headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="nw-nodrag flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">{toolbar}</div>
        <Button variant="ghost" size="sm" onClick={() => downloadCsv(csvName, csv ?? table)}>
          <DownloadIcon /> Export CSV
        </Button>
      </div>
    </div>
  );
}
