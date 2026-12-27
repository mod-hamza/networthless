import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { ReceiptTape } from "@/components/receipt-tape";

export function AuthShell({ title, blurb, children }: { title: string; blurb: string; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <aside className="on-sidebar hidden flex-col justify-between gap-8 bg-sidebar p-10 text-sidebar-foreground lg:flex">
        <Link href="/" className="self-start">
          <Logo className="text-2xl" />
        </Link>
        <div aria-hidden="true" className="mx-auto w-80 -rotate-2">
          <ReceiptTape />
        </div>
        <p className="text-base">Self-hosted. Your database, your problem, your data.</p>
      </aside>
      <main className="flex items-center justify-center p-5">
        <div className="w-full max-w-sm space-y-5">
          <Link href="/" className="inline-block lg:hidden">
            <Logo className="text-xl" />
          </Link>
          <div>
            <h1 className="text-2xl font-extrabold">{title}</h1>
            <p className="text-muted-foreground">{blurb}</p>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
