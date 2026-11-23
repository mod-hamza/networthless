"use client";

import { useState, useTransition } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { celebrate } from "@/components/celebrate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import {
  beginEnrollAction,
  confirmEnrollAction,
  createTokenAction,
  disableTotpAction,
  regenerateCodesAction,
  revokeAllTokensAction,
  revokeSessionAction,
  revokeTokenAction,
  stepUpAction,
} from "./actions";

type Status = { totpEnabled: boolean; enrollmentPending: boolean; recoveryCodesRemaining: number };
type SessionRow = { id: string; ip: string | null; userAgent: string | null; lastUsedAt: string };
type TokenRow = {
  id: string;
  name: string;
  scopes: string[];
  ipAllowlist: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

function Err({ msg }: { msg?: string | null }) {
  return msg ? (
    <p role="alert" className="text-sm text-destructive">
      {msg}
    </p>
  ) : null;
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          toast.error("Could not copy. Select the text and copy it by hand.");
        }
      }}
    >
      {done ? <Check className="size-4" /> : <Copy className="size-4" />}
      {done ? "Copied" : label}
    </Button>
  );
}

/** Password re-entry for sensitive actions. `onDone` retries the action once step-up succeeds. */
function StepUpPrompt({ totpEnabled, onDone }: { totpEnabled: boolean; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await stepUpAction(pw, code);
          if (r.ok) onDone();
          else setError(r.error);
        });
      }}
    >
      <p className="text-sm">Confirm it is you to continue. This lasts 10 minutes.</p>
      <div className="space-y-2">
        <Label htmlFor="su-pw">Password</Label>
        <Input id="su-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
      </div>
      {totpEnabled ? (
        <div className="space-y-2">
          <Label htmlFor="su-code">Authentication code</Label>
          <Input id="su-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required />
        </div>
      ) : null}
      <Err msg={error} />
      <Button type="submit" disabled={pending}>
        {pending ? "Checking..." : "Confirm"}
      </Button>
    </form>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <div className="space-y-3 rounded-md border border-primary/40 bg-muted/40 p-3">
      <p className="text-sm font-medium">Recovery codes</p>
      <p className="text-sm text-muted-foreground">
        Each code works once. This is the only time they are shown. Store them somewhere that is not this browser.
      </p>
      <ul className="grid grid-cols-1 gap-1 font-mono text-sm sm:grid-cols-2">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <CopyButton text={codes.join("\n")} label="Copy all" />
    </div>
  );
}

function TwoFactor({ status }: { status: Status }) {
  const [enroll, setEnroll] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [needStepUp, setNeedStepUp] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [pending, start] = useTransition();

  const regenerate = () =>
    start(async () => {
      const r = await regenerateCodesAction();
      if (r.ok) {
        setCodes(r.recoveryCodes);
        setNeedStepUp(false);
        setError(null);
      } else if (r.stepUpRequired) setNeedStepUp(true);
      else setError(r.error);
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Two-factor authentication
          <Badge variant={status.totpEnabled ? "default" : "outline"}>{status.totpEnabled ? "On" : "Off"}</Badge>
        </CardTitle>
        <CardDescription>
          {status.totpEnabled
            ? `${status.recoveryCodesRemaining} recovery codes left.`
            : "A six digit code from an authenticator app on top of your password."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {codes ? <RecoveryCodes codes={codes} /> : null}

        {!status.totpEnabled && !enroll ? (
          <Button
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await beginEnrollAction();
                if (r.ok) {
                  setEnroll({ qrDataUrl: r.qrDataUrl, secret: r.secret });
                  setError(null);
                } else setError(r.error);
              })
            }
          >
            Set up two-factor
          </Button>
        ) : null}

        {!status.totpEnabled && enroll ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await confirmEnrollAction(code);
                if (r.ok) {
                  setCodes(r.recoveryCodes);
                  setEnroll(null);
                  setCode("");
                  setError(null);
                  celebrate("coin");
                } else setError(r.error);
              });
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enroll.qrDataUrl} alt="QR code for your authenticator app" width={224} height={224} className="rounded-md border bg-white" />
            <p className="text-sm text-muted-foreground">
              Scan with your authenticator app, or enter this key by hand:{" "}
              <span className="select-all font-mono">{enroll.secret}</span>
            </p>
            <div className="space-y-2">
              <Label htmlFor="totp-code">Code from the app</Label>
              <Input id="totp-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required />
            </div>
            <Button type="submit" disabled={pending}>
              Confirm and turn on
            </Button>
          </form>
        ) : null}

        {status.totpEnabled ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={pending} onClick={regenerate}>
              New recovery codes
            </Button>
            <Button variant="outline" onClick={() => setDisabling((v) => !v)}>
              Turn off
            </Button>
          </div>
        ) : null}

        {needStepUp ? <StepUpPrompt totpEnabled={status.totpEnabled} onDone={regenerate} /> : null}

        {disabling ? (
          <form
            className="space-y-3 rounded-md border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await disableTotpAction(pw, code);
                if (r.ok) {
                  setDisabling(false);
                  setPw("");
                  setCode("");
                  setCodes(null);
                  setError(null);
                  toast.success("Two-factor is off.");
                } else setError(r.error);
              });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="dis-pw">Password</Label>
              <Input id="dis-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dis-code">Authentication or recovery code</Label>
              <Input id="dis-code" value={code} onChange={(e) => setCode(e.target.value)} required />
            </div>
            <Button type="submit" variant="destructive" disabled={pending}>
              Turn off two-factor
            </Button>
          </form>
        ) : null}
        <Err msg={error} />
      </CardContent>
    </Card>
  );
}

function Sessions({ sessions, currentSessionId }: { sessions: SessionRow[]; currentSessionId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
        <CardDescription>Everywhere you are signed in.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 text-sm">
                <p className="truncate font-medium">{s.userAgent ?? "Unknown device"}</p>
                <p className="text-muted-foreground">
                  {s.ip ?? "unknown address"} · last active {fmt(s.lastUsedAt)}
                </p>
              </div>
              {s.id === currentSessionId ? (
                <Badge variant="secondary">This device</Badge>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const r = await revokeSessionAction(s.id);
                      setError(r.ok ? null : r.error);
                    })
                  }
                >
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Err msg={error} />
      </CardContent>
    </Card>
  );
}

function Tokens({ tokens, totpEnabled }: { tokens: TokenRow[]; totpEnabled: boolean }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState("transaction.read, account.read");
  const [days, setDays] = useState("90");
  const [ips, setIps] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needStepUp, setNeedStepUp] = useState(false);
  const [pending, start] = useTransition();

  const create = () =>
    start(async () => {
      const r = await createTokenAction({ name, scopes, expiresInDays: days, ips });
      if (r.ok) {
        setFresh(r.token);
        setNeedStepUp(false);
        setError(null);
        setName("");
      } else if (r.stepUpRequired) setNeedStepUp(true);
      else setError(r.error);
    });

  const active = tokens.filter((t) => !t.revokedAt);
  return (
    <Card>
      <CardHeader>
        <CardTitle>API tokens</CardTitle>
        <CardDescription>For the assistant and other clients. A token is shown once, then only its hash is kept.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {fresh ? (
          <div className="space-y-2 rounded-md border border-primary/40 bg-muted/40 p-3">
            <p className="text-sm font-medium">Copy this token now. It will not be shown again.</p>
            <p className="break-all font-mono text-sm">{fresh}</p>
            <CopyButton text={fresh} />
          </div>
        ) : null}

        <ul className="divide-y">
          {active.length === 0 ? <li className="py-2 text-sm text-muted-foreground">No tokens. Nothing can reach in.</li> : null}
          {active.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 text-sm">
                <p className="font-medium">{t.name}</p>
                <p className="text-muted-foreground">
                  {t.scopes.join(", ")} · expires {t.expiresAt ? fmt(t.expiresAt) : "never"} · last used {fmt(t.lastUsedAt)}
                  {t.ipAllowlist.length ? ` · only from ${t.ipAllowlist.join(", ")}` : ""}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await revokeTokenAction(t.id);
                    setError(r.ok ? null : r.error);
                  })
                }
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
        {active.length > 1 ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" size="sm">
                Revoke all
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Revoke every token?</AlertDialogTitle>
                <AlertDialogDescription>Clients using them stop working immediately.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => start(async () => void (await revokeAllTokensAction()))}>Revoke all</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}

        <form
          className="space-y-3 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <p className="text-sm font-medium">New token</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="tk-name">Name</Label>
              <Input id="tk-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tk-days">Expires in days (0 = never)</Label>
              <Input id="tk-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tk-scopes">Scopes</Label>
              <Input id="tk-scopes" value={scopes} onChange={(e) => setScopes(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tk-ips">Allowed IPs (optional)</Label>
              <Input id="tk-ips" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.5, 10.0.0.0/24" />
            </div>
          </div>
          <Err msg={error} />
          <Button type="submit" disabled={pending}>
            Create token
          </Button>
        </form>
        {needStepUp ? <StepUpPrompt totpEnabled={totpEnabled} onDone={create} /> : null}
      </CardContent>
    </Card>
  );
}

export function SecurityForm({
  status,
  sessions,
  currentSessionId,
  tokens,
}: {
  status: Status;
  sessions: SessionRow[];
  currentSessionId: string;
  tokens: TokenRow[];
}) {
  return (
    <div className="space-y-6">
      <TwoFactor status={status} />
      <Sessions sessions={sessions} currentSessionId={currentSessionId} />
      <Tokens tokens={tokens} totpEnabled={status.totpEnabled} />
    </div>
  );
}
