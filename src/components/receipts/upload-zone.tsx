"use client";

import { CameraIcon, UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { Anim } from "@/components/anim/lottie";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type UploadResponse = { items?: { filename: string; attachmentId: string | null; error: string | null }[]; error?: string };

/** Drag and drop or pick receipts (JPEG, PNG, HEIC, PDF). The mobile input opens the camera. */
export function UploadZone({ processing }: { processing: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);

  const send = async (list: FileList | File[]) => {
    const files = Array.from(list);
    if (files.length === 0) return;
    setUploading(files.map((f) => f.name));
    try {
      const body = new FormData();
      for (const f of files) body.append("files", f);
      const res = await fetch("/api/receipts", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as UploadResponse;
      if (!res.ok) {
        toast.error(json.error ?? "Upload failed");
        return;
      }
      const items = json.items ?? [];
      const bad = items.filter((i) => i.error);
      for (const b of bad) toast.error(`${b.filename}: ${b.error}`);
      const ok = items.length - bad.length;
      if (ok > 0) toast.success(ok === 1 ? "Receipt added. Check the draft below." : `${ok} receipts added. Check the drafts below.`);
    } catch {
      toast.error("Upload failed. Check your connection and try again.");
    } finally {
      setUploading([]);
      if (input.current) input.current.value = "";
      if (camera.current) camera.current.value = "";
      router.refresh();
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void send(e.dataTransfer.files);
  };

  const busy = uploading.length > 0;
  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border border-dashed p-6 text-center transition-colors",
          over ? "border-primary bg-primary/5" : "bg-card",
        )}
      >
        <UploadIcon className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground">Drop receipts here. JPEG, PNG, HEIC or PDF. Nothing is booked until you confirm it.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
            <UploadIcon /> Choose files
          </Button>
          <Button type="button" size="sm" className="sm:hidden" disabled={busy} onClick={() => camera.current?.click()}>
            <CameraIcon /> Take photo
          </Button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/*,application/pdf"
          className="sr-only"
          aria-label="Receipt files"
          onChange={(e) => e.target.files && void send(e.target.files)}
        />
        <input
          ref={camera}
          type="file"
          accept="image/*,application/pdf"
          capture="environment"
          className="sr-only"
          aria-label="Take a photo of a receipt"
          onChange={(e) => e.target.files && void send(e.target.files)}
        />
      </div>
      {busy || processing > 0 ? (
        <div className="space-y-2" aria-live="polite">
          {(busy ? uploading : Array.from({ length: processing }, () => "Reading receipt")).map((name, i) => (
            <div key={`${name}-${i}`} className="flex items-center gap-3 overflow-hidden rounded-xl border bg-card p-3">
              <Anim name="loading-coin" size={40} loop />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="truncate text-sm font-medium">{name}</p>
                <div className="h-2 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                <div className="h-2 w-1/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
