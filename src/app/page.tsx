import { CodeIcon, TerminalIcon } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CopyBlock } from "@/components/copy-block";
import { Logo } from "@/components/logo";
import { ReceiptTape } from "@/components/receipt-tape";
import { getContextOrNull } from "@/server/auth/session";

export const dynamic = "force-dynamic";

const REPO = "https://github.com/mod-hamza/networthless";

const NAV = [
  ["#what", "What it does"],
  ["#agent", "Agent safety"],
  ["#privacy", "Privacy"],
  ["#install", "Install"],
] as const;

const FEATURES = [
  ["Accounts and net worth", "Every account, any currency, one total. Debts included, unfortunately."],
  ["Transactions", "Fast entry, filters, bulk edits. Rules categorise; duplicate detection flags repeats."],
  ["Receipt OCR", "Photograph a receipt and check the fields side by side before anything is saved."],
  ["Budgets and goals", "Monthly limits with what is left, and targets with a date."],
  ["Bills and debt", "Recurring bills before they land, and a payoff plan for what you owe."],
  ["Reports", "Build your own, save it, or read a year of spending off a calendar."],
] as const;

const SAFETY = [
  ["Allow, ask or deny", "“Ask” stops and shows a before and after of exactly what would change."],
  ["Activity log", "What it did, written down where you can read it."],
  ["Rollback", "Undo a change it made from the log."],
  ["Same rules elsewhere", "The Telegram bot and the MCP server answer to the same permissions."],
] as const;

const PRIVACY = [
  ["Your Postgres", "Data lives in a database you run, back up and can query yourself."],
  ["Nothing phones home", "No analytics, no tracking, no hosted service. If you add an AI key or Telegram, what you send them goes to those services."],
  ["Privacy mode", "One click turns every amount into ••••, for trains and screen shares."],
] as const;

const EXAMPLE_BUDGET = [
  ["Rent", 100, "1,450 / 1,450"],
  ["Groceries", 92, "413 / 450"],
  ["Eating out", 134, "over by 68"],
  ["Transport", 79, "143 / 180"],
] as const;

export default async function LandingPage() {
  if (await getContextOrNull()) redirect("/dashboard");
  return (
    <>
      <div className="on-sidebar bg-sidebar text-sidebar-foreground">
        <nav aria-label="Site" className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <Logo className="text-2xl" />
          <div className="hidden gap-6 font-medium md:flex">
            {NAV.map(([href, label]) => (
              <a key={href} href={href} className="py-2 hover:underline">
                {label}
              </a>
            ))}
          </div>
          <Link href="/login" className="inline-flex min-h-11 items-center rounded-full border-2 border-current px-4 font-semibold">
            Sign in
          </Link>
        </nav>
        <header className="mx-auto max-w-6xl px-4 pt-8">
          <h1 className="max-w-4xl text-4xl font-extrabold tracking-tight md:text-5xl">
            The receipt for your <span className="text-[#ffe14f]">entire life.</span>
          </h1>
          <div className="my-8 flex flex-wrap items-end justify-between gap-6">
            <p className="max-w-xl text-lg">
              Track what you own, what you owe and where it went, in any currency. Open source and self-hosted on your own Postgres. No bank sync, no SaaS, no tracking.
            </p>
            <div className="flex flex-wrap gap-3">
              <a href="#install" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-[#ffe14f] px-6 font-semibold text-[#14152e]">
                <TerminalIcon className="size-4" /> Run it with Docker
              </a>
              <a href={REPO} className="inline-flex min-h-12 items-center gap-2 rounded-full border-2 border-current px-6 font-semibold">
                <CodeIcon className="size-4" /> View on GitHub
              </a>
            </div>
          </div>
          <div className="grid gap-3 rounded-t-xl bg-background p-3 text-foreground md:grid-cols-[20rem_1fr]">
            <ReceiptTape />
            <section className="border-t-4 border-foreground bg-card p-4">
              <h2 className="mb-3 text-lg font-extrabold">Budget vs actual</h2>
              {EXAMPLE_BUDGET.map(([name, pct, text]) => (
                <div key={name} className="py-2">
                  <div className="mb-1 flex justify-between gap-3">
                    <span>{name}</span>
                    <span className={pct > 100 ? "num font-semibold text-negative" : "num"}>{text}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className={pct > 100 ? "h-2 bg-negative" : "h-2 bg-primary"} style={{ width: `${Math.min(pct, 100)}%` }} />
                  </div>
                </div>
              ))}
            </section>
          </div>
        </header>
      </div>

      <main className="mx-auto max-w-6xl px-4">
        <section id="what" className="py-12">
          <h2 className="mb-4 text-3xl font-extrabold">What it does</h2>
          <div className="border-t-4 border-foreground">
            {FEATURES.map(([title, body]) => (
              <div key={title} className="grid gap-1 border-b py-4 md:grid-cols-[16rem_1fr]">
                <h3 className="text-lg font-extrabold">{title}</h3>
                <p className="text-base text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="agent" className="py-8">
          <h2 className="text-3xl font-extrabold">An agent on a short leash</h2>
          <p className="mt-3 text-base">The AI is optional and uses your own provider key. You decide what it may do, per action.</p>
          <dl className="mt-5 grid gap-4 border-t-4 border-foreground pt-5 text-base md:grid-cols-2">
            {SAFETY.map(([title, body]) => (
              <div key={title}>
                <dt className="font-bold">{title}</dt>
                <dd className="text-muted-foreground">{body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="privacy" className="py-12">
          <h2 className="text-3xl font-extrabold">Your data stays on your machine</h2>
          <div className="mt-5 grid gap-6 border-t-4 border-foreground pt-5 text-base md:grid-cols-3">
            {PRIVACY.map(([title, body]) => (
              <div key={title}>
                <h3 className="text-lg font-extrabold">{title}</h3>
                <p className="text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="install" className="grid gap-6 pb-12 md:grid-cols-[1fr_1.4fr]">
          <div>
            <h2 className="text-3xl font-extrabold">Run it yourself</h2>
            <p className="mt-3 text-base">
              You need Docker with Compose; Postgres is included. Before starting, set <code className="num">MASTER_KEY</code>, <code className="num">POSTGRES_PASSWORD</code> and{" "}
              <code className="num">BACKUP_AGE_RECIPIENT</code> in <code className="num">.env</code> (the{" "}
              <a href={`${REPO}#readme`} className="underline underline-offset-2">
                README
              </a>{" "}
              says how), then open <code className="num">localhost:3000</code>.
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <CopyBlock label="Get it" code={`git clone ${REPO}.git\ncd networthless && cp .env.example .env`} />
            <CopyBlock label="Start it" code="docker compose up -d --build" />
          </div>
        </section>

        <section className="mb-12 flex flex-wrap items-center justify-between gap-4 bg-accent p-6 text-accent-foreground">
          <div>
            <h2 className="text-2xl font-extrabold">Read the code before you trust it</h2>
            <p className="text-base">That is rather the point.</p>
          </div>
          <a href={REPO} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-[#14152e] px-6 font-semibold text-white">
            <CodeIcon className="size-4" /> Source on GitHub
          </a>
        </section>
      </main>

      <footer className="border-t-4 border-foreground bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-3 px-4 py-6">
          <Logo className="text-xl" />
          <p>
            Open source under <a href={`${REPO}/blob/main/LICENSE`} className="underline underline-offset-2">AGPL-3.0</a>. Not financial advice, as you may have guessed.
          </p>
        </div>
      </footer>
    </>
  );
}
