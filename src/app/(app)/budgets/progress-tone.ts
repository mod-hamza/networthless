/** Fill color for <Progress/>: green under 80, amber 80-100, red over 100. Targets the indicator child. */
export function progressTone(pct: number): string {
  if (pct > 100) return "bg-destructive/20 [&>*]:bg-destructive";
  if (pct >= 80) return "bg-amber-500/20 [&>*]:bg-amber-500";
  return "";
}
