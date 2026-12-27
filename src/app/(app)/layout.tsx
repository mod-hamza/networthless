import { LogOutIcon } from "lucide-react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { AppShellClient } from "@/components/app-shell-client";
import { Logo } from "@/components/logo";
import { GlobalSearch } from "@/components/global-search";
import { NotificationBell } from "@/components/notification-bell";
import { PageTransition } from "@/components/motion";
import { BottomNav, SidebarNav } from "@/components/nav";
import { PrivacyToggle } from "@/components/privacy-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { getContext } from "@/server/auth/session";
import { getHousehold } from "@/server/services/household";
import { isDemoHousehold } from "@/server/services/demo";
import { getOnboardingState } from "@/server/services/onboarding";
import { logoutAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getContext();
  if (!(await getOnboardingState(ctx, {})).completed) redirect("/onboarding");
  const household = await getHousehold(ctx, {});
  const demo = await isDemoHousehold(ctx);

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[14rem_1fr]">
      <aside className="on-sidebar sticky top-0 hidden h-dvh flex-col bg-sidebar text-sidebar-foreground md:flex">
        <div className="flex h-14 shrink-0 items-center px-5">
          <Logo className="text-lg" />
        </div>
        <SidebarNav />
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background/95 px-4 backdrop-blur">
          <Logo className="text-base md:hidden" />
          <span className="hidden truncate text-sm text-muted-foreground md:block">{household.name}</span>
          <div className="flex items-center gap-1">
            <GlobalSearch />
            <NotificationBell />
            <PrivacyToggle />
            <ThemeToggle />
            <form action={logoutAction}>
              <Button variant="ghost" size="icon" type="submit" aria-label="Sign out">
                <LogOutIcon />
              </Button>
            </form>
          </div>
        </header>
        {demo ? (
          <div className="flex items-center justify-center gap-2 bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground">
            <span>Demo mode. None of this money is real (unlike yours).</span>
            <Link href="/settings/demo" className="underline underline-offset-2">
              Exit demo
            </Link>
          </div>
        ) : null}
        <main className="mx-auto w-full max-w-5xl flex-1 p-4 pb-24 md:p-8 md:pb-8"><PageTransition>{children}</PageTransition></main>
      </div>
      <BottomNav />
      <AppShellClient />
    </div>
  );
}
