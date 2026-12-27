"use client";

import { CopyIcon } from "lucide-react";
import { useState } from "react";

export function CopyBlock({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    // Clipboard needs a secure context; on plain http the text is still selectable.
    navigator.clipboard?.writeText(code).then(() => setCopied(true), () => setCopied(false));
  return (
    <div className="on-sidebar bg-[#14152e] text-[#eef0ff]">
      <div className="flex items-center justify-between border-b border-white/20 px-3 py-1">
        <span className="text-xs">{label}</span>
        <button type="button" onClick={copy} className="inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold">
          <CopyIcon className="size-3.5" /> <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre tabIndex={0} className="num overflow-x-auto p-3 text-sm leading-6">
        {code}
      </pre>
    </div>
  );
}
