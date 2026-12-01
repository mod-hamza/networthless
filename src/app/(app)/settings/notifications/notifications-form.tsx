"use client";

import { useState, useTransition } from "react";
import { Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { CHANNEL_LABELS, EVENT_LABELS, EVENT_TYPES } from "@/server/notify/events";
import {
  createChannelAction,
  deleteChannelAction,
  saveRoutingAction,
  setChannelEnabledAction,
  testChannelAction,
  type NewChannelInput,
} from "./actions";

type ChannelType = keyof typeof CHANNEL_LABELS;
type Channel = { id: string; type: ChannelType; name: string; enabled: boolean };
type Route = { event: string; channelIds: string[] };

const selectCls =
  "h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

function Field({ id, label, hint, ...props }: { id: string; label: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function AddChannel({ telegramEnvToken, onDone }: { telegramEnvToken: boolean; onDone: () => void }) {
  const [type, setType] = useState<ChannelType>("telegram");
  const [f, setF] = useState<Record<string, string>>({});
  const [priv, setPriv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const v = (k: string) => f[k] ?? "";

  const submit = () => {
    setError(null);
    const name = v("name") || CHANNEL_LABELS[type];
    let input: NewChannelInput;
    switch (type) {
      case "telegram":
        input = { type, name, botToken: v("botToken"), chatId: v("chatId") };
        break;
      case "discord":
        input = { type, name, webhookUrl: v("webhookUrl") };
        break;
      case "ntfy":
        input = { type, name, serverUrl: v("serverUrl"), topic: v("topic"), token: v("token"), allowPrivate: priv };
        break;
      case "webhook":
        input = { type, name, url: v("url"), secret: v("secret"), allowPrivate: priv };
        break;
    }
    start(async () => {
      const r = await createChannelAction(input);
      if (!r.ok) return setError(r.error);
      toast.success("Channel added");
      setF({});
      setPriv(false);
      const s = "webhookSecret" in r ? (r.webhookSecret as string | undefined) : undefined;
      if (s) setSecret(s);
      else onDone();
    });
  };

  if (secret) {
    return (
      <div className="space-y-3 rounded-md border border-primary/40 bg-muted/40 p-3">
        <p className="text-sm font-medium">Webhook signing secret</p>
        <p className="text-sm text-muted-foreground">
          Shown once. Requests carry <code>X-NetWorthless-Signature: sha256=&lt;hmac of the raw body&gt;</code>.
        </p>
        <code className="block break-all rounded bg-background p-2 text-xs">{secret}</code>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setSecret(null);
            onDone();
          }}
        >
          I saved it
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ch-type">Type</Label>
          <select
            id="ch-type"
            className={selectCls}
            value={type}
            onChange={(e) => {
              setType(e.target.value as ChannelType);
              setError(null);
            }}
          >
            {(Object.keys(CHANNEL_LABELS) as ChannelType[]).map((t) => (
              <option key={t} value={t}>
                {CHANNEL_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <Field id="ch-name" label="Name" placeholder={CHANNEL_LABELS[type]} value={v("name")} onChange={set("name")} maxLength={60} />
      </div>

      {type === "telegram" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            id="ch-bot"
            label="Bot token"
            type="password"
            autoComplete="off"
            value={v("botToken")}
            onChange={set("botToken")}
            hint={telegramEnvToken ? "Optional: the server already has TELEGRAM_BOT_TOKEN." : "From @BotFather."}
            required={!telegramEnvToken}
          />
          <Field id="ch-chat" label="Chat id" value={v("chatId")} onChange={set("chatId")} required />
        </div>
      ) : null}

      {type === "discord" ? (
        <Field
          id="ch-discord"
          label="Webhook URL"
          type="password"
          autoComplete="off"
          value={v("webhookUrl")}
          onChange={set("webhookUrl")}
          placeholder="https://discord.com/api/webhooks/..."
          required
        />
      ) : null}

      {type === "ntfy" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ch-ntfy-url" label="Server URL" placeholder="https://ntfy.sh" value={v("serverUrl")} onChange={set("serverUrl")} />
          <Field id="ch-ntfy-topic" label="Topic" value={v("topic")} onChange={set("topic")} required />
          <Field
            id="ch-ntfy-token"
            label="Access token (optional)"
            type="password"
            autoComplete="off"
            value={v("token")}
            onChange={set("token")}
          />
        </div>
      ) : null}

      {type === "webhook" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ch-hook-url" label="URL" value={v("url")} onChange={set("url")} placeholder="https://example.com/hook" required />
          <Field
            id="ch-hook-secret"
            label="Signing secret (optional)"
            type="password"
            autoComplete="off"
            value={v("secret")}
            onChange={set("secret")}
            hint="Leave empty to generate one. Minimum 16 characters."
          />
        </div>
      ) : null}

      {type === "ntfy" || type === "webhook" ? (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={priv} onCheckedChange={(c) => setPriv(c === true)} />
          Allow a private network address (self-hosted on your LAN)
        </label>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Adding..." : "Add channel"}
      </Button>
    </form>
  );
}

export function NotificationsForm({
  canManage,
  telegramEnvToken,
  channels,
  routes,
  quietHours,
}: {
  canManage: boolean;
  telegramEnvToken: boolean;
  channels: Channel[];
  routes: Route[];
  quietHours: { start: string; end: string } | null;
}) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [matrix, setMatrix] = useState<Record<string, Set<string>>>(() =>
    Object.fromEntries(EVENT_TYPES.map((e) => [e, new Set(routes.find((r) => r.event === e)?.channelIds ?? [])])),
  );
  const [qOn, setQOn] = useState(quietHours !== null);
  const [qStart, setQStart] = useState(quietHours?.start ?? "22:00");
  const [qEnd, setQEnd] = useState(quietHours?.end ?? "07:00");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, startSave] = useTransition();

  const test = async (id: string) => {
    setBusy(id);
    const r = await testChannelAction(id);
    setBusy(null);
    if (r.ok) toast.success("Test message sent");
    else toast.error(r.error ?? "Test failed");
  };

  const toggle = (event: string, channelId: string, on: boolean) =>
    setMatrix((m) => {
      const next = new Set(m[event]);
      if (on) next.add(channelId);
      else next.delete(channelId);
      return { ...m, [event]: next };
    });

  const save = () => {
    setSaveError(null);
    startSave(async () => {
      const r = await saveRoutingAction(
        EVENT_TYPES.map((e) => ({ event: e, channelIds: [...matrix[e]] })),
        qOn ? { start: qStart, end: qEnd } : null,
      );
      if (r.ok) toast.success("Routing saved");
      else setSaveError(r.error);
    });
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Channels</CardTitle>
          <CardDescription>Secrets are write-only. Once saved they are never shown again.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {channels.length === 0 ? (
            <p className="text-sm text-muted-foreground">No external channels. The inbox in the header still works.</p>
          ) : (
            <ul className="divide-y">
              {channels.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{c.name}</p>
                    <p className="text-xs text-muted-foreground">{CHANNEL_LABELS[c.type]}</p>
                  </div>
                  {canManage ? (
                    <div className="flex items-center gap-2">
                      <Switch
                        aria-label={`${c.name} enabled`}
                        checked={c.enabled}
                        onCheckedChange={async (on) => {
                          const r = await setChannelEnabledAction(c.id, on);
                          if (!r.ok) toast.error(r.error);
                        }}
                      />
                      <Button variant="outline" size="sm" disabled={busy === c.id} onClick={() => void test(c.id)}>
                        <Send className="size-4" />
                        {busy === c.id ? "Sending..." : "Test"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${c.name}`}
                        onClick={async () => {
                          const r = await deleteChannelAction(c.id);
                          if (r.ok) toast.success("Channel removed");
                          else toast.error(r.error);
                        }}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canManage ? (
            adding ? (
              <AddChannel telegramEnvToken={telegramEnvToken} onDone={() => setAdding(false)} />
            ) : (
              <Button variant="outline" onClick={() => setAdding(true)}>
                Add channel
              </Button>
            )
          ) : (
            <p className="text-xs text-muted-foreground">Only owners and admins can change channels.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Routing</CardTitle>
          <CardDescription>Pick where each event goes besides the inbox.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {channels.length === 0 ? (
            <p className="text-sm text-muted-foreground">Add a channel first.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Event</th>
                    {channels.map((c) => (
                      <th key={c.id} className="px-2 py-2 text-center font-medium">
                        {c.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {EVENT_TYPES.map((e) => (
                    <tr key={e} className="border-b last:border-0">
                      <td className="py-2 pr-3">{EVENT_LABELS[e]}</td>
                      {channels.map((c) => (
                        <td key={c.id} className="px-2 py-2 text-center">
                          <Checkbox
                            aria-label={`${EVENT_LABELS[e]} to ${c.name}`}
                            disabled={!canManage}
                            checked={matrix[e].has(c.id)}
                            onCheckedChange={(on) => toggle(e, c.id, on === true)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="space-y-2 rounded-md border p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Switch checked={qOn} onCheckedChange={setQOn} disabled={!canManage} aria-label="Quiet hours" />
              Quiet hours
            </label>
            <p className="text-xs text-muted-foreground">
              External messages wait until the window ends (household time zone). The inbox is never held back.
            </p>
            {qOn ? (
              <div className="flex flex-wrap items-center gap-3">
                <div className="space-y-1">
                  <Label htmlFor="q-start">From</Label>
                  <Input id="q-start" type="time" value={qStart} onChange={(e) => setQStart(e.target.value)} disabled={!canManage} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="q-end">Until</Label>
                  <Input id="q-end" type="time" value={qEnd} onChange={(e) => setQEnd(e.target.value)} disabled={!canManage} />
                </div>
              </div>
            ) : null}
          </div>

          {saveError ? (
            <p role="alert" className="text-sm text-destructive">
              {saveError}
            </p>
          ) : null}
          {canManage ? (
            <Button onClick={save} disabled={saving}>
              {saving ? "Saving..." : "Save routing"}
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
