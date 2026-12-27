"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CheckIcon, SendIcon, WrenchIcon, XIcon } from "lucide-react";
import { Anim } from "@/components/anim/lottie";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ApprovalCard } from "./approval-card";
import { MicButton } from "./mic-button";
import type { ApprovalCardData, ChatEvent, ChatTurn } from "./types";

type Chip = { id: string; label: string; state: "running" | "ok" | "failed" };
type Msg = { id: number; role: "user" | "assistant"; text: string; chips: Chip[]; approvals: ApprovalCardData[]; error?: string; live?: boolean };

export const SUGGESTIONS = ["How much did I spend on dining last month?", "Suggest budget allocations", "Always put Spinneys under Groceries"];

let nextId = 1;

/** Streaming chat with the agent. Shared by the slide-over panel and the /agent page. */
export function ChatPanel({ className, autoFocus }: { className?: string; autoFocus?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [voice, setVoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [msgs]);
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  useEffect(() => () => abort.current?.abort(), []);

  function patch(id: number, fn: (m: Msg) => Msg) {
    setMsgs((all) => all.map((m) => (m.id === id ? fn(m) : m)));
  }

  function apply(id: number, e: ChatEvent) {
    if (e.type === "text") patch(id, (m) => ({ ...m, text: m.text + e.delta }));
    else if (e.type === "tool_call") patch(id, (m) => ({ ...m, chips: [...m.chips, { id: e.id, label: e.label, state: "running" }] }));
    else if (e.type === "tool_result") patch(id, (m) => ({ ...m, chips: m.chips.map((c) => (c.id === e.id ? { ...c, state: e.ok ? "ok" : "failed" } : c)) }));
    else if (e.type === "approval") patch(id, (m) => ({ ...m, approvals: [...m.approvals, e.approval] }));
    else if (e.type === "summaries") {
      patch(id, (m) => {
        let i = 0;
        return { ...m, chips: m.chips.map((c) => (c.state === "ok" && e.items[i] ? { ...c, label: e.items[i++].label } : c)) };
      });
    } else if (e.type === "error") patch(id, (m) => ({ ...m, error: e.message }));
    else if (e.type === "done") patch(id, (m) => ({ ...m, live: false, text: m.text || e.answer }));
  }

  async function send(text: string, viaVoice: boolean) {
    const message = text.trim();
    if (!message || busy) return;
    const history: ChatTurn[] = msgs
      .filter((m) => m.text && !m.error)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.text }));
    const aid = nextId++;
    setMsgs((all) => [...all, { id: nextId++, role: "user", text: message, chips: [], approvals: [] }, { id: aid, role: "assistant", text: "", chips: [], approvals: [], live: true }]);
    setInput("");
    setVoice(false);
    setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const res = await fetch("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, source: viaVoice ? "voice" : "web", history }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        patch(aid, (m) => ({ ...m, live: false, error: j.error ?? "The agent is not reachable. Try again." }));
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          try {
            apply(aid, JSON.parse(line.slice(6)) as ChatEvent);
          } catch {
            // Skip a malformed frame.
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") patch(aid, (m) => ({ ...m, error: "Connection lost. Try again." }));
    } finally {
      patch(aid, (m) => ({ ...m, live: false }));
      setBusy(false);
      abort.current = null;
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input, voice);
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(input, voice);
    }
  }

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-2" aria-live="polite">
        {msgs.length === 0 ? (
          <div className="space-y-3 pt-6 text-center">
            <p className="text-sm text-muted-foreground">Ask about your money. It will not touch anything without asking you first.</p>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void send(s, false)}
                  className="rounded-full border px-3 py-1.5 text-left text-sm transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {msgs.map((m) => (
          <div key={m.id} className={cn("flex flex-col gap-2", m.role === "user" ? "items-end" : "items-start")}>
            {m.role === "user" ? (
              <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{m.text}</p>
            ) : (
              <>
                {m.chips.length > 0 ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {m.chips.map((c) => (
                      <li key={c.id} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground">
                        {c.state === "ok" ? <CheckIcon className="size-3" /> : c.state === "failed" ? <XIcon className="size-3" /> : <WrenchIcon className="size-3" />}
                        {c.label}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {m.text ? <p className="max-w-[92%] whitespace-pre-wrap text-sm">{m.text}</p> : null}
                {m.approvals.map((a) => (
                  <div key={a.id} className="w-full">
                    <ApprovalCard approval={a} />
                  </div>
                ))}
                {m.live && !m.text ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status">
                    <Anim name="loading-coin" loop size={24} /> Thinking
                  </span>
                ) : null}
                {m.error ? (
                  <p role="alert" className="text-sm text-destructive">
                    {m.error}
                  </p>
                ) : null}
              </>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form onSubmit={onSubmit} className="flex items-end gap-2 border-t p-3" aria-label="Message the agent">
        <Textarea
          ref={box}
          aria-label="Message"
          rows={1}
          placeholder="Ask or tell the agent..."
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
          }}
          onKeyDown={onKey}
          className="max-h-32 min-h-9 flex-1 resize-none"
        />
        <MicButton
          disabled={busy}
          onText={(t) => {
            setInput((v) => (v ? `${v} ${t}` : t));
            setVoice(true);
            box.current?.focus();
          }}
        />
        <Button type="submit" size="icon" aria-label="Send" disabled={busy || !input.trim()}>
          <SendIcon />
        </Button>
      </form>
    </div>
  );
}
