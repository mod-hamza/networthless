"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Bell, CheckCheck } from "lucide-react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  fetchBellAction,
  markAllReadAction,
  markReadAction,
  type BellItem,
} from "@/app/(app)/settings/notifications/actions";

const POLL_MS = 60_000;

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function NotificationBell({ className }: { className?: string }) {
  const [items, setItems] = useState<BellItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [bump, setBump] = useState(0);
  const [, start] = useTransition();
  const prev = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetchBellAction();
      setItems(r.items);
      setUnread(r.unreadCount);
      if (prev.current !== null && r.unreadCount > prev.current) setBump((b) => b + 1);
      prev.current = r.unreadCount;
    } catch {
      /* offline or signed out: keep the last known state */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const readOne = (id: string) => {
    setItems((xs) => xs.map((x) => (x.id === id && !x.read ? { ...x, read: true } : x)));
    setUnread((u) => Math.max(0, u - (items.find((x) => x.id === id)?.read ? 0 : 1)));
    start(async () => {
      await markReadAction(id);
      void refresh();
    });
  };

  const readAll = () => {
    setItems((xs) => xs.map((x) => ({ ...x, read: true })));
    setUnread(0);
    prev.current = 0;
    start(async () => {
      await markAllReadAction();
    });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void refresh();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn("relative", className)}
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        >
          <motion.span
            key={bump}
            className="inline-flex"
            style={{ transformOrigin: "50% 0%" }}
            animate={bump > 0 ? { rotate: [0, -18, 14, -10, 6, 0], y: [0, -4, 0, -2, 0] } : undefined}
            transition={{ duration: 0.7, ease: "easeOut" }}
          >
            <Bell className="size-5" />
          </motion.span>
          {unread > 0 ? (
            <motion.span
              key={`b${unread}`}
              initial={{ scale: 0.4 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 500, damping: 14 }}
              className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
            >
              {unread > 99 ? "99+" : unread}
            </motion.span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <p className="text-sm font-medium">Notifications</p>
          <Button variant="ghost" size="sm" onClick={readAll} disabled={unread === 0}>
            <CheckCheck className="size-4" />
            Mark all read
          </Button>
        </div>
        {items.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">Nothing yet. Your money is behaving.</p>
        ) : (
          <ul className="max-h-96 divide-y overflow-y-auto">
            {items.map((n) => {
              const inner = (
                <>
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-primary")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm", !n.read && "font-medium")}>{n.title}</span>
                    {n.body ? <span className="line-clamp-2 block text-xs text-muted-foreground">{n.body}</span> : null}
                    <span className="block text-xs text-muted-foreground">{ago(n.createdAt)}</span>
                  </span>
                </>
              );
              const cls = "flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-muted/60";
              return (
                <li key={n.id}>
                  {n.link && n.link.startsWith("/") ? (
                    <Link
                      href={n.link}
                      className={cls}
                      onClick={() => {
                        readOne(n.id);
                        setOpen(false);
                      }}
                    >
                      {inner}
                    </Link>
                  ) : (
                    <button type="button" className={cls} onClick={() => readOne(n.id)}>
                      {inner}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="border-t px-3 py-2 text-right">
          <Link href="/settings/notifications" className="text-xs text-muted-foreground hover:underline" onClick={() => setOpen(false)}>
            Notification settings
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
