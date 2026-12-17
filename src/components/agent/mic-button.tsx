"use client";

import { MicIcon, SquareIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDictation } from "./use-dictation";

/** Mic button for chat and quick-add. Hidden when the browser can neither recognise nor record. */
export function MicButton({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const { supported, listening, busy, toggle } = useDictation({ onText, onError: (m) => toast.error(m) });
  if (!supported) return null;
  return (
    <Button
      type="button"
      variant={listening ? "default" : "outline"}
      size="icon"
      aria-label={listening ? "Stop recording" : "Dictate"}
      aria-pressed={listening}
      disabled={disabled || busy}
      onClick={toggle}
      className={listening ? "animate-pulse motion-reduce:animate-none" : undefined}
    >
      {listening ? <SquareIcon /> : <MicIcon />}
    </Button>
  );
}
