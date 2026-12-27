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
  Trash2Icon,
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
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboardIcon, group: "Overview", mobile: true },
  { href: "/net-worth", label: "Net worth", icon: LandmarkIcon, group: "Overview", mobile: false },
  { href: "/insights", label: "Insights", icon: LightbulbIcon, group: "Overview", mobile: false },
  { href: "/reports", label: "Reports", icon: ChartPieIcon, group: "Overview", mobile: false },
  { href: "/accounts", label: "Accounts", icon: WalletIcon, group: "Money", mobile: true },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRightIcon, group: "Money", mobile: true },
  { href: "/income", label: "Income", icon: BanknoteIcon, group: "Money", mobile: false },
  { href: "/recurring", label: "Recurring", icon: CalendarClockIcon, group: "Money", mobile: false },
  { href: "/review", label: "Review", icon: InboxIcon, group: "Money", mobile: false },
  { href: "/budgets", label: "Budgets", icon: PiggyBankIcon, group: "Plan", mobile: false },
  { href: "/goals", label: "Goals", icon: GoalIcon, group: "Plan", mobile: false },
  { href: "/planning", label: "Planning", icon: TrendingUpIcon, group: "Plan", mobile: false },
  { href: "/projects", label: "Projects", icon: BriefcaseIcon, group: "Plan", mobile: false },
  { href: "/shared", label: "Shared", icon: HandCoinsIcon, group: "Plan", mobile: false },
  { href: "/agent", label: "Agent", icon: BotIcon, group: "Tools", mobile: true },
  { href: "/rules", label: "Rules", icon: SparklesIcon, group: "Tools", mobile: false },
  { href: "/organize", label: "Organize", icon: FolderTreeIcon, group: "Tools", mobile: false },
  { href: "/trash", label: "Trash", icon: Trash2Icon, group: "Tools", mobile: false },
  { href: "/settings", label: "Settings", icon: SettingsIcon, group: "Tools", mobile: false },
] as const;

const GROUPS = ["Overview", "Money", "Plan", "Tools"] as const;

const BOTTOM_ITEMS = [
  ...NAV_ITEMS.filter((i) => i.mobile),
  { href: "/more", label: "More", icon: MenuIcon, mobile: true },
] as const;

export function SidebarNav() {
  const pathname = usePathname();
  const reduced = useReducedMotion();
  return (
    <nav className="flex min-h-0 flex-col overflow-y-auto px-3 pb-3" aria-label="Main">
      {GROUPS.map((group) => (
        <div key={group} className="flex flex-col">
          <div className="mt-3 px-2.5 pb-1 text-xs opacity-80">{group}</div>
          {NAV_ITEMS.filter((i) => i.group === group).map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative isolate flex items-center gap-2.5 rounded-full px-2.5 py-1 transition-colors [&_svg]:size-4",
                  active ? "font-bold text-accent-foreground" : "hover:bg-white/10",
                )}
              >
                {active ? (
                  <motion.span
                    layoutId="nav-pill-side"
                    className="absolute inset-0 -z-10 rounded-full bg-accent"
                    transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
                  />
                ) : null}
                <Icon />
                {label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function BottomNav() {
  const pathname = usePathname();
  const reduced = useReducedMotion();
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 flex border-t bg-card pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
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
              active && "font-bold text-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId="nav-pill-bottom"
                className="absolute inset-x-0 top-0 h-1 bg-primary"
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
