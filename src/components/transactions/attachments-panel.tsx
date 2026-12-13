"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Item = { id: string; filename: string; mimeType: string; sizeBytes: number; url: string };

const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,text/plain,text/csv,.txt,.csv";

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Attachments for one transaction: signed-URL thumbnails, drag/drop or camera upload, delete. */
export function AttachmentsPanel({ transactionId, readOnly = false }: { transactionId: string; readOnly?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/attachments?transactionId=${encodeURIComponent(transactionId)}`, { cache: "no-store" });
    if (res.ok) setItems(((await res.json()) as { items: Item[] }).items);
  }, [transactionId]);

  useEffect(() => {
    void load();
    // Signed URLs live 5 minutes; refresh a little before they lapse.
    const t = setInterval(() => void load(), 4 * 60_000);
    return () => clearInterval(t);
  }, [load]);

  const upload = async (files: FileList | File[]) => {
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.set("file", file);
        body.set("transactionId", transactionId);
        const res = await fetch("/api/attachments", { method: "POST", body });
        if (!res.ok) toast.error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Upload failed");
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const res = await fetch(`/api/attachments/${id}`, { method: "DELETE" });
    if (res.ok) setItems((xs) => xs.filter((x) => x.id !== id));
    else toast.error("Could not delete");
  };

  return (
    <section aria-label="Attachments" className="space-y-2">
      <h3 className="text-sm font-medium">Attachments</h3>
      {items.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {items.map((a) => (
            <li key={a.id} className="group relative overflow-hidden rounded-lg border bg-muted/30">
              <a href={`${a.url}&download=1`} className="block" aria-label={`Download ${a.filename}`}>
                {a.mimeType.startsWith("image/") && a.mimeType !== "image/heic" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.url} alt={a.filename} className="h-24 w-full object-cover" loading="lazy" />
                ) : (
                  <div className="flex h-24 items-center justify-center text-xs font-medium uppercase text-muted-foreground">
                    {a.mimeType.split("/")[1]}
                  </div>
                )}
                <div className="truncate px-2 py-1 text-xs">
                  {a.filename} <span className="text-muted-foreground">{kb(a.sizeBytes)}</span>
                </div>
              </a>
              {!readOnly ? (
                <button
                  type="button"
                  onClick={() => void remove(a.id)}
                  className="absolute right-1 top-1 rounded-md bg-background/90 px-1.5 py-0.5 text-xs shadow-xs hover:bg-background"
                  aria-label={`Delete ${a.filename}`}
                >
                  Delete
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No receipts yet. Paperwork builds character.</p>
      )}
      {!readOnly ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
          }}
          className={cn(
            "flex flex-wrap items-center justify-center gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground",
            over && "border-primary bg-primary/5",
          )}
        >
          <span>Drop files here or</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? "Uploading..." : "Choose file"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => camRef.current?.click()}>
            Take photo
          </Button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={camRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      ) : null}
    </section>
  );
}
