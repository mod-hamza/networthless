"use client";

import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { useHydratedPrivacy } from "@/components/money";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { usePrivacy } from "@/stores/privacy";

const selectCls =
  "flex h-9 w-full max-w-xs rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

export function AppearanceForm() {
  const { theme, setTheme } = useTheme();
  const { hydrated, hidden } = useHydratedPrivacy();
  const setHidden = usePrivacy((s) => s.set);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <Card>
      <CardContent className="max-w-md space-y-6">
        <div className="space-y-2">
          <Label htmlFor="ap-theme">Theme</Label>
          <select id="ap-theme" className={selectCls} value={mounted ? (theme ?? "system") : "system"} onChange={(e) => setTheme(e.target.value)}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="ap-privacy">Start with amounts hidden</Label>
            <p className="text-xs text-muted-foreground">
              Privacy mode is remembered in this browser only. Shift+H toggles it anywhere.
            </p>
          </div>
          <Switch id="ap-privacy" checked={hydrated && hidden} disabled={!hydrated} onCheckedChange={setHidden} aria-label="Start with amounts hidden" />
        </div>
      </CardContent>
    </Card>
  );
}
