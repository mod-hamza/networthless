export type ChartTable = { caption: string; headers: string[]; rows: (string | number)[][] };

function cell(v: string | number): string {
  let s = String(v);
  // Spreadsheet formula injection: neutralise text that starts like a formula.
  if (typeof v === "string" && /^[=+@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(t: Pick<ChartTable, "headers" | "rows">): string {
  return [t.headers, ...t.rows].map((r) => r.map(cell).join(",")).join("\r\n");
}

/** Client-side download of the chart's own data. */
export function downloadCsv(filename: string, t: Pick<ChartTable, "headers" | "rows">) {
  const blob = new Blob([toCsv(t)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
