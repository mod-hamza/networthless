"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CURRENCIES } from "@/db/currencies";
import { createBudgetAction } from "./actions";
import { METHOD_HELP, METHOD_LABEL, PERIOD_LABEL } from "./dto";

type Method = keyof typeof METHOD_LABEL;
type Period = keyof typeof PERIOD_LABEL;

export function NewBudgetDialog({ baseCurrency }: { baseCurrency: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [method, setMethod] = useState<Method>("limits");
  const [periodType, setPeriodType] = useState<Period>("monthly");
  const [anchorDay, setAnchorDay] = useState("1");
  const [anchorDate, setAnchorDate] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [currency, setCurrency] = useState(baseCurrency);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await createBudgetAction({
        name,
        method,
        periodType,
        periodAnchorDay: periodType === "custom_day" ? Number(anchorDay) : undefined,
        periodAnchor: periodType === "biweekly" || periodType === "custom_range" ? anchorDate : undefined,
        rangeEnd: periodType === "custom_range" ? rangeEnd : undefined,
        currency,
      });
      if (res.error !== undefined) {
        setError(res.error);
        return;
      }
      setOpen(false);
      router.push(`/budgets/${res.id}`);
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon /> New budget
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New budget</DialogTitle>
            <DialogDescription>Pick a method and a period. Both are locked once you add allocations.</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="b-name">Name</Label>
            <Input id="b-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Monthly household" maxLength={80} required />
          </div>

          <div className="space-y-1.5">
            <Label>Method</Label>
            <Select value={method} onValueChange={(v) => setMethod(v as Method)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(METHOD_LABEL) as Method[]).map((m) => (
                  <SelectItem key={m} value={m}>
                    {METHOD_LABEL[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{METHOD_HELP[method]}</p>
          </div>

          <div className="space-y-1.5">
            <Label>Period</Label>
            <Select value={periodType} onValueChange={(v) => setPeriodType(v as Period)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(PERIOD_LABEL) as Period[]).map((p) => (
                  <SelectItem key={p} value={p}>
                    {PERIOD_LABEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {periodType === "custom_day" ? (
            <div className="space-y-1.5">
              <Label htmlFor="b-day">Day of month the period starts</Label>
              <Input id="b-day" type="number" min={1} max={31} value={anchorDay} onChange={(e) => setAnchorDay(e.target.value)} required />
            </div>
          ) : null}
          {periodType === "biweekly" ? (
            <div className="space-y-1.5">
              <Label htmlFor="b-anchor">First day of any period</Label>
              <Input id="b-anchor" type="date" value={anchorDate} onChange={(e) => setAnchorDate(e.target.value)} required />
            </div>
          ) : null}
          {periodType === "custom_range" ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="b-start">Start</Label>
                <Input id="b-start" type="date" value={anchorDate} onChange={(e) => setAnchorDate(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-end">End</Label>
                <Input id="b-end" type="date" value={rangeEnd} onChange={(e) => setRangeEnd(e.target.value)} required />
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label>Currency</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.code} {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={pending || !name.trim()}>
              {pending ? "Creating..." : "Create budget"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
