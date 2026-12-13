"use client";

import {
  ArrowLeftRightIcon,
  BanknoteIcon,
  BotIcon,
  BriefcaseIcon,
  CalendarClockIcon,
  ChartPieIcon,
  FolderTreeIcon,
  GoalIcon,
  HandCoinsIcon,
  InboxIcon,
  LightbulbIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  MenuIcon,
  PiggyBankIcon,
  SettingsIcon,
  SparklesIcon,
  TrendingUpIcon,
  WalletIcon,
} from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";

/** Add one entry per top-level section as phases land. */
// `mobile: true` items show in the bottom nav; the rest live under /more on phones.
export const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboardIcon, mobile: true },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRightIcon, mobile: true },
  { href: "/accounts", label: "Accounts", icon: WalletIcon, mobile: true },
  { href: "/budgets", label: "Budgets", icon: PiggyBankIcon, mobile: true },
  { href: "/review", label: "Review", icon: InboxIcon, mobile: false },
  { href: "/recurring", label: "Recurring", icon: CalendarClockIcon, mobile: false },
  { href: "/income", label: "Income", icon: BanknoteIcon, mobile: false },
  { href: "/goals", label: "Goals", icon: GoalIcon, mobile: false },
  { href: "/planning", label: "Planning", icon: TrendingUpIcon, mobile: false },
  { href: "/shared", label: "Shared", icon: HandCoinsIcon, mobile: false },
  { href: "/projects", label: "Projects", icon: BriefcaseIcon, mobile: false },
  { href: "/insights", label: "Insights", icon: LightbulbIcon, mobile: false },
  { href: "/reports", label: "Reports", icon: ChartPieIcon, mobile: false },
  { href: "/organize", label: "Organize", icon: FolderTreeIcon, mobile: false },
  { href: "/rules", label: "Rules", icon: SparklesIcon, mobile: false },
  { href: "/agent", label: "Agent", icon: BotIcon, mobile: false },
  { href: "/net-worth", label: "Net worth", icon: LandmarkIcon, mobile: false },
  { href: "/settings", label: "Settings", icon: SettingsIcon, mobile: false },
] as const;

const BOTTOM_ITEMS = [
  ...NAV_ITEMS.filter((i) => i.mobile),
  { href: "/more", label: "More", icon: MenuIcon, mobile: true },
] as const;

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
      {BOTTOM_ITEMS.map(({ href, label, icon: Icon }) => {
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
