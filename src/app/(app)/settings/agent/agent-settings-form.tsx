"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { AGENT_STATUS_EVENT } from "@/components/agent/chat-launcher";
import { Money } from "@/components/money";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AgentPolicy } from "@/server/agent/store";
import { cn } from "@/lib/utils";
import { killSwitchAction, stepUpAction, updateSettingsAction, type SettingsPatch, type SettingsResult } from "./actions";

const LEVELS = ["deny", "ask", "allow"] as const;

export function AgentSettingsForm({
  initial,
  actionTypes,
  spend,
}: {
  initial: AgentPolicy;
  actionTypes: string[];
  spend: { usedCents: number; capCents: number; percent: number };
}) {
  const [s, setS] = useState(initial);
  const [bulk, setBulk] = useState(String(initial.bulkLimit));
  const [error, setError] = useState<string | null>(null);
  const [needStepUp, setNeedStepUp] = useState(false);
  const retry = useRef<(() => Promise<void>) | null>(null);
  const [, start] = useTransition();

  /** Optimistic save. Rolls back on error; asks for the password when the server wants a fresh step-up. */
  function save(patch: SettingsPatch, optimistic: Partial<AgentPolicy>) {
    const prev = s;
    setS((x) => ({ ...x, ...optimistic }));
    setError(null);
    const attempt = async () => {
      const r: SettingsResult = await updateSettingsAction(patch);
      if (r.ok) {
        setS(r.settings);
        setBulk(String(r.settings.bulkLimit));
        if (patch.masterEnabled !== undefined) window.dispatchEvent(new Event(AGENT_STATUS_EVENT));
        return;
      }
      setS(prev);
      setBulk(String(prev.bulkLimit));
      if (r.stepUpRequired) {
        retry.current = async () => {
          setS((x) => ({ ...x, ...optimistic }));
          await attempt();
        };
        setNeedStepUp(true);
      } else setError(r.error);
    };
    start(() => void attempt());
  }

  function setLevel(action: string, level: (typeof LEVELS)[number]) {
    save({ permissionMatrix: { [action]: level } as SettingsPatch["permissionMatrix"] }, { permissionMatrix: { ...s.permissionMatrix, [action]: level } });
  }

  async function kill() {
    const r = await killSwitchAction();
    if (r.ok) {
      setS((x) => ({ ...x, masterEnabled: false }));
      window.dispatchEvent(new Event(AGENT_STATUS_EVENT));
      toast.success(`Agent off. ${r.tokensRevoked} token(s) revoked, ${r.approvalsRejected} approval(s) rejected.`);
    } else if (r.stepUpRequired) {
      retry.current = async () => {
        await kill();
      };
      setNeedStepUp(true);
    } else setError(r.error);
  }

  return (
    <div className="space-y-6">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Card>
        <CardContent className="flex items-center justify-between gap-4 pt-6">
          <div>
            <Label htmlFor="agent-master" className="text-lg font-semibold">
              Agent {s.masterEnabled ? "is on" : "is off"}
            </Label>
            <p className="text-sm text-muted-foreground">Off hides the chat, rejects Telegram, MCP and voice, and makes agent tokens do nothing. Flip it back any time.</p>
          </div>
          <Switch id="agent-master" checked={s.masterEnabled} onCheckedChange={(v) => save({ masterEnabled: v }, { masterEnabled: v })} className="h-8 w-14 [&>span]:size-7 [&>span]:translate-x-0.5 [&>span]:data-[state=checked]:translate-x-[26px]" />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex items-center justify-between gap-4 pt-6">
          <div>
            <Label htmlFor="agent-nl">Use agent for natural-language entry</Label>
            <p className="text-sm text-muted-foreground">Quick add gets an &ldquo;Ask agent&rdquo; button that parses free text and shows a preview first. Off keeps the plain parser, with no AI call.</p>
          </div>
          <Switch id="agent-nl" checked={s.nlEntryEnabled} onCheckedChange={(v) => save({ nlEntryEnabled: v }, { nlEntryEnabled: v })} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Permissions</CardTitle>
          <CardDescription>Deny blocks it. Ask needs your approval each time. Allow lets it run. Enforced by the app, not by the prompt.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Action</TableHead>
                <TableHead className="text-right">Level</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {actionTypes.map((a) => {
                const current = s.permissionMatrix[a as keyof typeof s.permissionMatrix];
                return (
                  <TableRow key={a}>
                    <TableCell className="font-mono text-xs">{a}</TableCell>
                    <TableCell>
                      <div role="radiogroup" aria-label={`${a} permission`} className="ml-auto inline-flex w-fit rounded-md border p-0.5">
                        {LEVELS.map((l) => (
                          <button
                            key={l}
                            type="button"
                            role="radio"
                            aria-checked={current === l}
                            onClick={() => current !== l && setLevel(a, l)}
                            className={cn(
                              "rounded px-2.5 py-1 text-xs font-medium capitalize outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
                              current === l ? (l === "deny" ? "bg-destructive text-destructive-foreground" : l === "allow" ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground") : "text-muted-foreground hover:bg-secondary",
                            )}
                          >
                            {l}
                          </button>
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Safeguards</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-end gap-3">
            <div className="space-y-2">
              <Label htmlFor="agent-bulk">Bulk limit</Label>
              <Input id="agent-bulk" type="number" min={1} max={500} value={bulk} onChange={(e) => setBulk(e.target.value)} className="w-28" />
            </div>
            <Button
              variant="outline"
              disabled={Number(bulk) === s.bulkLimit || !Number.isInteger(Number(bulk)) || Number(bulk) < 1 || Number(bulk) > 500}
              onClick={() => save({ bulkLimit: Number(bulk) }, { bulkLimit: Number(bulk) })}
            >
              Save
            </Button>
            <p className="pb-2 text-sm text-muted-foreground">Changes above this per run need approval.</p>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="agent-untrusted">Confirm destructive actions after reading untrusted text</Label>
              <p className="text-sm text-muted-foreground">Payee names and notes can carry instructions. This asks you first, whatever the matrix says.</p>
            </div>
            <Switch id="agent-untrusted" checked={s.untrustedConfirm} onCheckedChange={(v) => save({ untrustedConfirm: v }, { untrustedConfirm: v })} />
          </div>
          <div className="text-sm">
            <p>
              Monthly LLM cap: <Money minor={s.monthlyCapCents} currency="USD" decimals={2} />, used {Math.round(spend.percent)}% (<Money minor={spend.usedCents} currency="USD" decimals={2} />). Warns at {s.warnPercent}%.
            </p>
            <Link href="/settings/providers" className="text-muted-foreground underline underline-offset-4">
              Change the cap in AI providers
            </Link>
          </div>
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="font-medium">Kill switch</p>
            <p className="text-sm text-muted-foreground">Turn off the agent and revoke all its tokens. Pending approvals are rejected.</p>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive">Revoke all agent access</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Turn off the agent and revoke all its tokens?</AlertDialogTitle>
                <AlertDialogDescription>Telegram and MCP stop working until you make new tokens. Past changes stay, and you can still roll them back.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void kill()}>Turn off and revoke</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardContent>
      </Card>

      <StepUpDialog
        open={needStepUp}
        onCancel={() => {
          setNeedStepUp(false);
          retry.current = null;
        }}
        onDone={() => {
          setNeedStepUp(false);
          const fn = retry.current;
          retry.current = null;
          if (fn) start(() => void fn());
        }}
      />
    </div>
  );
}

/** Password prompt for sensitive changes. On success the blocked change is retried once. */
function StepUpDialog({ open, onCancel, onDone }: { open: boolean; onCancel: () => void; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await stepUpAction(pw, code);
              if (r.ok) {
                setPw("");
                setCode("");
                setError(null);
                onDone();
              } else setError(r.error);
            });
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Confirm it is you</DialogTitle>
            <DialogDescription>Agent settings are sensitive. Enter your password to continue. This lasts 10 minutes.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="agent-su-pw">Password</Label>
            <Input id="agent-su-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-su-code">Authentication code (if two-factor is on)</Label>
            <Input id="agent-su-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !pw}>
              {pending ? "Checking..." : "Confirm"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
