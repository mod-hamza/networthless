"use client";

import { useActionState, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CURRENCIES } from "@/db/currencies";
import { registerAction } from "./actions";

const TZ_CURRENCY: Record<string, string> = {
  "Asia/Dubai": "AED",
  "Asia/Riyadh": "SAR",
  "Asia/Kolkata": "INR",
  "Asia/Calcutta": "INR",
  "Europe/London": "GBP",
  "Asia/Tokyo": "JPY",
  "Asia/Qatar": "QAR",
  "Asia/Kuwait": "KWD",
  "Asia/Bahrain": "BHD",
  "Asia/Karachi": "PKR",
};

export function RegisterForm() {
  const [state, action, pending] = useActionState(registerAction, undefined);
  const [tz, setTz] = useState("UTC");
  const [cur, setCur] = useState("USD");

  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    setTz(zone);
    const guess = TZ_CURRENCY[zone] ?? (zone.startsWith("Europe/") ? "EUR" : undefined);
    if (guess) setCur(guess);
  }, []);

  return (
    <Card>
      <CardContent>
        <form action={action} className="space-y-4">
          <input type="hidden" name="timezone" value={tz} />
          <div className="space-y-2">
            <Label htmlFor="name">Name</Label>
            <Input id="name" name="name" autoComplete="name" required autoFocus />
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="new-password" minLength={12} required />
            <p className="text-xs text-muted-foreground">At least 12 characters. Length beats cleverness.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="baseCurrency">Base currency</Label>
            <select
              id="baseCurrency"
              name="baseCurrency"
              value={cur}
              onChange={(e) => setCur(e.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:text-sm"
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} - {c.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">Fixed once you add your first transaction.</p>
          </div>
          {state?.error ? (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          ) : null}
          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Creating..." : "Create account"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
