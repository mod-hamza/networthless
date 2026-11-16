"use client";

import { LayoutDashboardIcon } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";

/** Add one entry per top-level section as phases land. */
export const NAV_ITEMS = [{ href: "/dashboard", label: "Dashboard", icon: LayoutDashboardIcon }] as const;

export function SidebarNav() {
  const pathname = usePathname();
  const reduced = useReducedMotion();
  return (
    <nav className="flex flex-col gap-1 p-3" aria-label="Main">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative isolate flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-accent-foreground [&_svg]:size-4",
              active && "font-medium text-accent-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId="nav-pill-side"
                className="absolute inset-0 -z-10 rounded-md bg-accent"
                transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
              />
            ) : null}
            <Icon />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function BottomNav() {
  const pathname = usePathname();
  const reduced = useReducedMotion();
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 flex border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      aria-label="Main"
    >
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex flex-1 flex-col items-center gap-1 py-2 text-xs text-muted-foreground [&_svg]:size-5",
              active && "text-primary",
            )}
          >
            {active ? (
              <motion.span
                layoutId="nav-pill-bottom"
                className="absolute inset-x-6 top-0 h-0.5 rounded-full bg-primary"
                transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
              />
            ) : null}
            <Icon />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
