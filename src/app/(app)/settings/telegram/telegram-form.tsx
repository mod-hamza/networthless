"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createCodeAction, unlinkAction } from "./actions";

type Link = { id: string; username: string | null; chatSuffix: string; linkedAt: string | null };

function Countdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));
  const mm = String(Math.floor(left / 60)).padStart(2, "0");
  const ss = String(left % 60).padStart(2, "0");
  return <span>{left === 0 ? "Expired. Make a new one." : `Expires in ${mm}:${ss}`}</span>;
}

export function TelegramForm({ configured, botUsername, links }: { configured: boolean; botUsername: string | null; links: Link[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [code, setCode] = useState<{ value: string; expiresAt: number } | null>(null);

  const generate = () =>
    start(async () => {
      const r = await createCodeAction();
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      setCode({ value: r.code, expiresAt: new Date(r.expiresAt).getTime() });
    });

  const remove = (id: string) =>
    start(async () => {
      const r = await unlinkAction(id);
      if (!r.ok) toast.error(r.error ?? "Could not unlink");
      else {
        toast.success("Unlinked");
        router.refresh();
      }
    });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Link a chat</CardTitle>
          <CardDescription>
            {configured
              ? botUsername
                ? `Open @${botUsername} in Telegram and send the code below.`
                : "Open your bot in Telegram and send the code below. (Could not reach Telegram to read the bot name.)"
              : "The bot is off. Set TELEGRAM_BOT_TOKEN on the server and restart to turn it on."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button onClick={generate} disabled={pending || !configured}>
            Generate link code
          </Button>
          {code ? (
            <div className="space-y-1" aria-live="polite">
              <div className="font-mono text-3xl tracking-widest">{code.value}</div>
              <p className="text-sm text-muted-foreground">
                <Countdown expiresAt={code.expiresAt} />
                {botUsername ? ` Or send /start ${code.value} to @${botUsername}.` : ""}
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Linked chats</CardTitle>
          <CardDescription>Anyone in a linked chat can ask about your money, so link only your own device.</CardDescription>
        </CardHeader>
        <CardContent>
          {links.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing linked. The bot is lonely.</p>
          ) : (
            <ul className="divide-y">
              {links.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <div className="text-sm font-medium">{l.username ? `@${l.username}` : `Chat ending ${l.chatSuffix}`}</div>
                    <div className="text-xs text-muted-foreground">Linked {l.linkedAt ? new Date(l.linkedAt).toLocaleString() : ""}</div>
                  </div>
                  <Button variant="outline" size="sm" disabled={pending} onClick={() => remove(l.id)}>
                    Unlink
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
