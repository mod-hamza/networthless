"use client";

import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { Anim } from "@/components/anim/lottie";
import { celebrate } from "@/components/celebrate";
import { CelebrateHost } from "@/components/celebrate-host";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import {
  addAccountAction,
  applyStarterAction,
  finishOnboardingAction,
  saveBudgetAction,
  saveCurrencyAction,
  saveRegionAction,
  saveStepAction,
} from "./actions";

type Acct = { id: string; name: string; type: string; currency: string };
type Props = {
  initialStep: number;
  baseCurrency: string;
  timezone: string;
  firstDayOfWeek: number;
  currencyLocked: boolean;
  currencies: { code: string; name: string }[];
  accounts: Acct[];
};

const STEPS = ["welcome", "currency", "region", "accounts", "budget", "categories", "providers", "notifications", "finish"] as const;

const selectCls =
  "flex h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50";

const REGION_CURRENCY: Record<string, string> = {
  US: "USD", CA: "CAD", GB: "GBP", AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR", EG: "EGP", IN: "INR", PK: "PKR",
  JP: "JPY", CH: "CHF", SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN", TR: "TRY", ZA: "ZAR", BR: "BRL", MX: "MXN",
  SG: "SGD", HK: "HKD", CN: "CNY", KR: "KRW",
  DE: "EUR", FR: "EUR", ES: "EUR", IT: "EUR", NL: "EUR", BE: "EUR", AT: "EUR", IE: "EUR", PT: "EUR", FI: "EUR", GR: "EUR",
};
const TZ_CURRENCY: [string, string][] = [
  ["Asia/Dubai", "AED"], ["Asia/Riyadh", "SAR"], ["Africa/Cairo", "EGP"], ["Asia/Kolkata", "INR"], ["Asia/Karachi", "PKR"],
  ["Asia/Tokyo", "JPY"], ["Europe/London", "GBP"], ["Europe/Zurich", "CHF"], ["Australia/", "AUD"], ["America/Toronto", "CAD"],
  ["America/Vancouver", "CAD"], ["America/", "USD"], ["Europe/", "EUR"],
];

function detectCurrency(): string | null {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    if (region && REGION_CURRENCY[region]) return REGION_CURRENCY[region];
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return TZ_CURRENCY.find(([p]) => tz.startsWith(p))?.[1] ?? null;
  } catch {
    return null;
  }
}

const ACCOUNT_TYPE_LABELS: [string, string][] = [
  ["bank", "Bank"],
  ["cash", "Cash"],
  ["credit_card", "Credit card"],
  ["loan", "Loan"],
  ["investment", "Investment"],
  ["asset", "Other asset"],
];

const METHODS = [
  { id: "tracking", title: "Tracking", body: "No limits. Just see where the money went. Good for starting out." },
  { id: "limits", title: "Limits", body: "Set a cap per category each period. Unspent money can roll over." },
  { id: "envelope", title: "Envelopes", body: "Give every unit of income a job before you spend it. Strictest, most control." },
] as const;

const PERIODS = [
  { id: "monthly", title: "Monthly", body: "Calendar month. Matches most paydays." },
  { id: "weekly", title: "Weekly", body: "Starts on your first day of week." },
  { id: "biweekly", title: "Every two weeks", body: "Starts today, repeats every 14 days." },
  { id: "custom_day", title: "Custom day", body: "Starts on a day you pick, for example payday." },
] as const;

export function Wizard(props: Props) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const [step, setStep] = useState(Math.min(props.initialStep, STEPS.length - 1));
  const [dir, setDir] = useState(1);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [currency, setCurrency] = useState(props.baseCurrency);
  const [detected, setDetected] = useState<string | null>(null);
  const [timezone, setTimezone] = useState(props.timezone);
  const [firstDay, setFirstDay] = useState(props.firstDayOfWeek);
  const [accounts, setAccounts] = useState<Acct[]>(props.accounts);
  const [draft, setDraft] = useState({ name: "", type: "bank", currency: props.baseCurrency, openingBalance: "" });
  const [method, setMethod] = useState<(typeof METHODS)[number]["id"]>("limits");
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["id"]>("monthly");
  const [anchorDay, setAnchorDay] = useState(1);
  const [starter, setStarter] = useState<number | null>(null);

  const tzList = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone");
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    const d = detectCurrency();
    if (d && d !== props.baseCurrency && props.currencies.some((c) => c.code === d)) setDetected(d);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz && props.timezone === "UTC") setTimezone(tz);
    } catch {
      /* keep household timezone */
    }
  }, [props.baseCurrency, props.currencies, props.timezone]);

  const go = (to: number) => {
    const next = Math.min(Math.max(to, 0), STEPS.length - 1);
    setDir(next >= step ? 1 : -1);
    setError(null);
    setStep(next);
    void saveStepAction(next);
    if (STEPS[next] === "finish") celebrate("confetti");
  };

  /** Run `fn`; advance only when it reports ok. */
  const commit = (fn: () => Promise<{ ok: boolean; error?: string }>, then = 1) => {
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error ?? "Something went wrong");
      else go(step + then);
    });
  };

  const finish = () =>
    startTransition(async () => {
      const r = await finishOnboardingAction();
      if (!r.ok) return setError(r.error);
      router.push("/dashboard");
      router.refresh();
    });

  const name = STEPS[step]!;
  const skip = () => go(step + 1);

  const nav = (onNext?: () => void, nextLabel = "Continue", canSkip = true) => (
    <div className="mt-6 flex items-center justify-between gap-2">
      <Button type="button" variant="ghost" onClick={() => go(step - 1)} disabled={pending || step === 0}>
        Back
      </Button>
      <div className="flex gap-2">
        {canSkip ? (
          <Button type="button" variant="ghost" onClick={skip} disabled={pending}>
            Skip
          </Button>
        ) : null}
        <Button type="button" onClick={onNext ?? skip} disabled={pending}>
          {pending ? "Saving..." : nextLabel}
        </Button>
      </div>
    </div>
  );

  const addAccount = () =>
    startTransition(async () => {
      const r = await addAccountAction(draft);
      if (!r.ok) return setError(r.error);
      setError(null);
      setAccounts((a) => [...a, (r as unknown as { account: Acct }).account]);
      setDraft({ name: "", type: "bank", currency: draft.currency, openingBalance: "" });
    });

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-background p-4">
      <CelebrateHost />
      <div className="w-full max-w-lg">
        <div className="mb-6 flex items-center justify-center gap-2" role="progressbar" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1} aria-label="Setup progress">
          {STEPS.map((s, i) => (
            <motion.span
              key={s}
              className={cn("h-2 rounded-full", i === step ? "bg-primary" : i < step ? "bg-primary/50" : "bg-muted")}
              animate={{ width: i === step ? 24 : 8 }}
              transition={{ duration: reduced ? 0 : 0.2 }}
            />
          ))}
        </div>

        <AnimatePresence mode="wait" custom={dir}>
          <motion.div
            key={name}
            custom={dir}
            initial={reduced ? false : { opacity: 0, x: dir * 32 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: dir * -32 }}
            transition={{ duration: reduced ? 0 : 0.18, ease: "easeOut" }}
          >
            <Card>
              <CardContent>
                {name === "welcome" && (
                  <div className="flex flex-col items-center gap-3 py-4 text-center">
                    <Anim name="empty-wallet" size={140} loop />
                    <h1 className="text-2xl font-semibold tracking-tight">Welcome to Net Worthless</h1>
                    <p className="text-muted-foreground">Let&apos;s see how worthless your net worth is.</p>
                    <p className="text-xs text-muted-foreground">About two minutes. Every step can be skipped and finished later.</p>
                    {nav(skip, "Start", false)}
                  </div>
                )}

                {name === "currency" && (
                  <div className="space-y-4">
                    <Heading title="Base currency" body="Totals and reports use this one. It locks after your first transaction." />
                    {detected && detected !== currency && !props.currencyLocked ? (
                      <p className="rounded-md bg-muted p-3 text-sm">
                        Looks like you are in {detected} territory.{" "}
                        <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => setCurrency(detected)}>
                          Use {detected}
                        </button>
                      </p>
                    ) : null}
                    <div className="space-y-2">
                      <Label htmlFor="ob-currency">Currency</Label>
                      <select id="ob-currency" className={selectCls} value={currency} disabled={props.currencyLocked} onChange={(e) => setCurrency(e.target.value)}>
                        {props.currencies.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} - {c.name}
                          </option>
                        ))}
                      </select>
                      {props.currencyLocked ? <p className="text-xs text-muted-foreground">Locked: this household already has transactions.</p> : null}
                    </div>
                    <Err msg={error} />
                    {nav(() => commit(() => (props.currencyLocked || currency === props.baseCurrency ? Promise.resolve({ ok: true }) : saveCurrencyAction(currency))), "Confirm")}
                  </div>
                )}

                {name === "region" && (
                  <div className="space-y-4">
                    <Heading title="Time zone and week" body="Decides which day a transaction lands on and when a period starts." />
                    <div className="space-y-2">
                      <Label htmlFor="ob-tz">Time zone</Label>
                      <Input id="ob-tz" list="ob-tz-list" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
                      <datalist id="ob-tz-list">
                        {tzList.map((t) => (
                          <option key={t} value={t} />
                        ))}
                      </datalist>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="ob-fdow">First day of week</Label>
                      <select id="ob-fdow" className={selectCls} value={firstDay} onChange={(e) => setFirstDay(Number(e.target.value))}>
                        {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => (
                          <option key={d} value={i}>
                            {d}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Err msg={error} />
                    {nav(() => commit(() => saveRegionAction(timezone, firstDay)))}
                  </div>
                )}

                {name === "accounts" && (
                  <div className="space-y-4">
                    <Heading title="First accounts" body="Add the places your money lives. The opening balance is what is in there today (negative for debt)." />
                    {accounts.length > 0 ? (
                      <ul className="divide-y rounded-md border text-sm">
                        {accounts.map((a) => (
                          <li key={a.id} className="flex justify-between px-3 py-2">
                            <span>{a.name}</span>
                            <span className="text-muted-foreground">
                              {a.type.replace("_", " ")} · {a.currency}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="col-span-2 space-y-1">
                        <Label htmlFor="ob-acc-name">Name</Label>
                        <Input id="ob-acc-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Main checking" />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="ob-acc-type">Type</Label>
                        <select id="ob-acc-type" className={selectCls} value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value })}>
                          {ACCOUNT_TYPE_LABELS.map(([v, l]) => (
                            <option key={v} value={v}>
                              {l}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="ob-acc-cur">Currency</Label>
                        <select id="ob-acc-cur" className={selectCls} value={draft.currency} onChange={(e) => setDraft({ ...draft, currency: e.target.value })}>
                          {props.currencies.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-2 space-y-1">
                        <Label htmlFor="ob-acc-bal">Opening balance</Label>
                        <Input id="ob-acc-bal" inputMode="decimal" value={draft.openingBalance} onChange={(e) => setDraft({ ...draft, openingBalance: e.target.value })} placeholder="0.00" />
                      </div>
                    </div>
                    <Err msg={error} />
                    <Button type="button" variant="outline" onClick={addAccount} disabled={pending || draft.name.trim() === ""}>
                      Add account
                    </Button>
                    {nav(undefined, accounts.length > 0 ? "Continue" : "Skip for now", accounts.length === 0 ? false : true)}
                  </div>
                )}

                {name === "budget" && (
                  <div className="space-y-4">
                    <Heading title="Budget style" body="You can change this later in Budgets." />
                    <Choice items={METHODS} value={method} onChange={setMethod} />
                    <h3 className="pt-2 text-sm font-medium">Period</h3>
                    <Choice items={PERIODS} value={period} onChange={setPeriod} />
                    {period === "custom_day" ? (
                      <div className="space-y-1">
                        <Label htmlFor="ob-day">Day of month (1-31)</Label>
                        <Input id="ob-day" type="number" min={1} max={31} value={anchorDay} onChange={(e) => setAnchorDay(Number(e.target.value))} />
                      </div>
                    ) : null}
                    <Err msg={error} />
                    {nav(() => commit(() => saveBudgetAction(method, period, anchorDay)))}
                  </div>
                )}

                {name === "categories" && (
                  <div className="space-y-4">
                    <Heading title="Starter categories" body="Groceries, rent, salary and friends, about 14 groups with subcategories. Edit or delete any of them later." />
                    {starter !== null ? <p className="text-sm text-primary">Added {starter} categories.</p> : null}
                    <Err msg={error} />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || starter !== null}
                      onClick={() =>
                        startTransition(async () => {
                          const r = await applyStarterAction();
                          if (!r.ok) return setError(r.error);
                          setStarter((r as unknown as { created: number }).created);
                        })
                      }
                    >
                      Add starter categories
                    </Button>
                    {nav(undefined, "Continue")}
                  </div>
                )}

                {name === "providers" && (
                  <div className="space-y-4">
                    <Heading title="Providers" body="LLM, receipt OCR and exchange rates are optional." />
                    <p className="rounded-md bg-muted p-3 text-sm">Set up later in Settings &gt; Providers.</p>
                    {nav(undefined, "Continue")}
                  </div>
                )}

                {name === "notifications" && (
                  <div className="space-y-4">
                    <Heading title="Notifications" body="Bill reminders and budget alerts." />
                    <p className="rounded-md bg-muted p-3 text-sm">Set up later in Settings &gt; Notifications.</p>
                    {nav(undefined, "Continue")}
                  </div>
                )}

                {name === "finish" && (
                  <div className="flex flex-col items-center gap-3 py-4 text-center">
                    <Anim name="confetti-burst" size={160} />
                    <h2 className="text-2xl font-semibold tracking-tight">All set</h2>
                    <p className="text-muted-foreground">Your net worth is now officially measured. Quick tour: the + button adds a transaction, Ctrl+K finds anything, Shift+H hides your numbers.</p>
                    <Err msg={error} />
                    <div className="mt-2 flex w-full items-center justify-between">
                      <Button type="button" variant="ghost" onClick={() => go(step - 1)} disabled={pending}>
                        Back
                      </Button>
                      <Button type="button" onClick={finish} disabled={pending}>
                        {pending ? "Opening..." : "Go to dashboard"}
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </motion.div>
        </AnimatePresence>
      </div>
    </main>
  );
}

function Heading({ title, body }: { title: string; body: string }) {
  return (
    <div className="space-y-1">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

function Err({ msg }: { msg: string | null }) {
  return msg ? (
    <p role="alert" className="text-sm text-destructive">
      {msg}
    </p>
  ) : null;
}

function Choice<T extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { id: T; title: string; body: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="grid gap-2" role="radiogroup">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="radio"
          aria-checked={value === it.id}
          onClick={() => onChange(it.id)}
          className={cn("rounded-lg border p-3 text-left transition-colors", value === it.id ? "border-primary bg-primary/5" : "hover:bg-secondary")}
        >
          <span className="block text-sm font-medium">{it.title}</span>
          <span className="block text-xs text-muted-foreground">{it.body}</span>
        </button>
      ))}
    </div>
  );
}
