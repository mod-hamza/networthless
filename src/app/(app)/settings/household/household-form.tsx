"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveHouseholdAction } from "./actions";

const selectCls =
  "flex h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function HouseholdForm(props: {
  name: string;
  baseCurrency: string;
  timezone: string;
  firstDayOfWeek: number;
  locked: boolean;
  canEdit: boolean;
  currencies: { code: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(saveHouseholdAction, undefined);
  const ro = !props.canEdit;
  return (
    <Card>
      <CardContent>
        <form action={action} className="max-w-md space-y-4">
          <div className="space-y-2">
            <Label htmlFor="hh-name">Name</Label>
            <Input id="hh-name" name="name" defaultValue={props.name} disabled={ro} required maxLength={80} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="hh-cur">Base currency</Label>
            <select id="hh-cur" name="baseCurrency" className={selectCls} defaultValue={props.baseCurrency} disabled={props.locked || ro}>
              {props.currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} - {c.name}
                </option>
              ))}
            </select>
            {props.locked ? (
              <p className="text-xs text-muted-foreground">Locked: base currency cannot change once the household has transactions.</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="hh-tz">Time zone</Label>
            <Input id="hh-tz" name="timezone" defaultValue={props.timezone} disabled={ro} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="hh-fdow">First day of week</Label>
            <select id="hh-fdow" name="firstDayOfWeek" className={selectCls} defaultValue={props.firstDayOfWeek} disabled={ro}>
              {DAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          {state?.error ? (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          ) : null}
          {state?.ok ? <p className="text-sm text-primary">Saved.</p> : null}
          {ro ? (
            <p className="text-sm text-muted-foreground">Only owners and admins can change these.</p>
          ) : (
            <Button type="submit" disabled={pending}>
              {pending ? "Saving..." : "Save"}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
