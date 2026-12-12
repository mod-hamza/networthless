"use client";

import { PlusIcon } from "lucide-react";
import { type FormEvent, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toMinor } from "@/lib/money";
import { addAssetValueAction, addPriceAction } from "./actions";

export type HoldingDTO = {
  id: string;
  name: string;
  symbol: string | null;
  accountName: string;
  quantity: string;
  currency: string;
  decimals: number;
  precision: number;
  latestPrice: string | null;
  priceDate: string | null;
  valueMinor: string | null;
  stale: boolean;
  daysSincePrice: number | null;
};

export type AssetDTO = {
  accountId: string;
  name: string;
  currency: string;
  decimals: number;
  valueMinor: string | null;
  valueDate: string | null;
};

const trimQty = (q: string) => (q.includes(".") ? q.replace(/0+$/, "").replace(/\.$/, "") : q);

function ValueDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  placeholder,
  onSubmit,
  today,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  label: string;
  placeholder: string;
  onSubmit: (value: string, date: string | null) => Promise<{ error: string } | { ok: true }>;
  today: string;
}) {
  const [value, setValue] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await onSubmit(value.trim(), date || null);
      if ("error" in r) return setError(r.error);
      setError(null);
      setValue("");
      setDate("");
      onOpenChange(false);
      toast.success("Saved.");
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="vd-value">{label}</Label>
            <Input id="vd-value" inputMode="decimal" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vd-date">Date</Label>
            <Input id="vd-date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
            <p className="text-xs text-muted-foreground">Blank means today. Same day replaces the earlier entry.</p>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Saving..." : "Save"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function HoldingsTable({ holdings, today }: { holdings: HoldingDTO[]; today: string }) {
  const [target, setTarget] = useState<HoldingDTO | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Holdings</CardTitle>
        <CardDescription>Value is quantity times the last price you entered. Nothing fetches prices for you.</CardDescription>
      </CardHeader>
      <CardContent>
        {holdings.length === 0 ? (
          <EmptyState anim="coin-drop" title="No holdings." body="Add positions to an investment or crypto account and they show up here." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead className="text-right">Quantity</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {holdings.map((h) => (
                <TableRow key={h.id}>
                  <TableCell>
                    <div className="font-medium">{h.name}</div>
                    <div className="text-xs text-muted-foreground">{[h.symbol, h.accountName].filter(Boolean).join(" · ")}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{trimQty(h.quantity)}</TableCell>
                  <TableCell className="text-right">
                    {h.latestPrice ? <Money minor={toMinor(h.latestPrice, h.precision).toString()} currency={h.currency} decimals={h.precision} /> : "No price"}
                    <div className="mt-0.5">
                      {h.stale ? (
                        <Badge variant="destructive">{h.daysSincePrice === null ? "Never priced" : `Stale, ${h.daysSincePrice}d`}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">{h.priceDate}</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">{h.valueMinor ? <Money minor={h.valueMinor} currency={h.currency} decimals={h.decimals} /> : "-"}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => setTarget(h)}>
                      <PlusIcon /> Price
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {target ? (
        <ValueDialog
          open
          onOpenChange={(o) => !o && setTarget(null)}
          title={`Price for ${target.name}`}
          description={`Price per unit in ${target.currency}.`}
          label="Price"
          placeholder="0.00"
          today={today}
          onSubmit={(value, date) => addPriceAction({ holdingId: target.id, price: value, date })}
        />
      ) : null}
    </Card>
  );
}

export function AssetsTable({ assets, today }: { assets: AssetDTO[]; today: string }) {
  const [target, setTarget] = useState<AssetDTO | null>(null);
  if (assets.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Other assets</CardTitle>
        <CardDescription>Property, vehicles and the like. Update the value when it changes.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y text-sm">
          {assets.map((a) => (
            <li key={a.accountId} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium">{a.name}</div>
                <div className="text-xs text-muted-foreground">{a.valueDate ? `As of ${a.valueDate}` : "No value yet"}</div>
              </div>
              <div className="flex items-center gap-3">
                {a.valueMinor ? <Money minor={a.valueMinor} currency={a.currency} decimals={a.decimals} /> : null}
                <Button size="sm" variant="outline" onClick={() => setTarget(a)}>
                  Update
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
      {target ? (
        <ValueDialog
          open
          onOpenChange={(o) => !o && setTarget(null)}
          title={`Value of ${target.name}`}
          description={`Current value in ${target.currency}.`}
          label="Value"
          placeholder="0.00"
          today={today}
          onSubmit={(value, date) => {
            let minor: bigint;
            try {
              minor = toMinor(value, target.decimals);
            } catch {
              return Promise.resolve({ error: "Enter a value like 250000.00" });
            }
            return addAssetValueAction({ accountId: target.accountId, value: minor.toString(), date });
          }}
        />
      ) : null}
    </Card>
  );
}
