"use client";

import { useEffect, useState } from "react";
import { BotIcon } from "lucide-react";
import { agentStatusAction } from "@/app/(app)/agent/actions";
import { registerCommand } from "@/components/command-registry";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ChatPanel } from "./chat-panel";

export const AGENT_CHAT_EVENT = "nw:agent-chat";
export const openAgentChat = () => window.dispatchEvent(new Event(AGENT_CHAT_EVENT));
export const AGENT_STATUS_EVENT = "nw:agent-status";

/** Floating bot button above the FAB plus the slide-over chat. Renders nothing while the master switch is off. */
export function ChatLauncher() {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void agentStatusAction().then((s) => {
        if (!alive) return;
        setEnabled(s.masterEnabled);
        if (!s.masterEnabled) setOpen(false);
      });
    load();
    window.addEventListener(AGENT_STATUS_EVENT, load);
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.removeEventListener(AGENT_STATUS_EVENT, load);
      window.removeEventListener("focus", load);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const on = () => setOpen(true);
    window.addEventListener(AGENT_CHAT_EVENT, on);
    const off = registerCommand({ id: "agent-chat", label: "Open agent chat", group: "Agent", icon: BotIcon, keywords: ["ai", "assistant", "ask"], run: openAgentChat });
    return () => {
      window.removeEventListener(AGENT_CHAT_EVENT, on);
      off();
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <>
      <button
        type="button"
        aria-label="Open agent chat"
        onClick={() => setOpen(true)}
        className="fixed bottom-36 right-4 z-40 grid size-12 place-items-center rounded-full border bg-card text-foreground shadow-lg outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none md:bottom-24 md:right-6"
      >
        <BotIcon className="size-5" />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Agent</SheetTitle>
            <SheetDescription>Asks before it changes anything.</SheetDescription>
          </SheetHeader>
          <ChatPanel autoFocus />
        </SheetContent>
      </Sheet>
    </>
  );
}
