import { cn } from "@/lib/utils";

/** Receipt, two entries, one highlighted total. Takes its ink from currentColor. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-[1.25em] shrink-0", className)} aria-hidden="true">
      <path d="M5 2h22v28l-3.67-3-3.66 3L16 27l-3.67 3-3.66-3L5 30z" fill="currentColor" />
      <path d="M10 8h12v3H10zM10 13.5h8v3h-8z" className="fill-[var(--logo-ink,var(--background))]" />
      <path d="M10 20h12v4H10z" fill="#ffe14f" />
    </svg>
  );
}

export function Logo({ className, markClassName }: { className?: string; markClassName?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-display font-extrabold tracking-tight", className)}>
      <LogoMark className={markClassName} />
      Net Worthless
    </span>
  );
}
