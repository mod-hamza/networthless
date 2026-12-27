"use client";

import { BookmarkIcon, PinIcon, PinOffIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteViewAction, saveViewAction } from "@/app/(app)/transactions/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { SavedViewDTO } from "./types";
import { useRouter } from "next/navigation";

const PIN_KEY = "nw.pinnedViews";

function readPins(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(PIN_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function SavedViewsMenu({ views }: { views: SavedViewDTO[] }) {
  const sp = useSearchParams();
  const router = useRouter();
  const [pins, setPins] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pending, start] = useTransition();

  useEffect(() => setPins(readPins()), []);

  const togglePin = (id: string) => {
    const next = pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];
    setPins(next);
    try {
      window.localStorage.setItem(PIN_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: pin lasts this session */
    }
  };

  const sorted = [...views].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) || a.name.localeCompare(b.name));
  const query = [...sp.entries()].filter(([k]) => k !== "page");
  const currentQuery = new URLSearchParams(query).toString();

  const save = () => {
    start(async () => {
      const r = await saveViewAction(name, currentQuery);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      toast.success(`Saved view "${r.view.name}"`);
      setOpen(false);
      setName("");
      router.refresh();
    });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            <BookmarkIcon /> Views
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel>Saved views</DropdownMenuLabel>
          {sorted.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">None yet. Filter, then save.</p> : null}
          {sorted.map((v) => (
            <div key={v.id} className="flex items-center gap-1 px-1">
              <Link
                href={v.query ? `?${v.query}` : "?"}
                className="min-w-0 flex-1 truncate rounded-sm px-2 py-1.5 text-sm hover:bg-secondary"
              >
                {v.name}
              </Link>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={pins.includes(v.id) ? `Unpin ${v.name}` : `Pin ${v.name}`}
                onClick={() => togglePin(v.id)}
              >
                {pins.includes(v.id) ? <PinOffIcon /> : <PinIcon />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={`Delete ${v.name}`}
                onClick={async () => {
                  const r = await deleteViewAction(v.id);
                  if ("error" in r) toast.error(r.error);
                  else router.refresh();
                }}
              >
                <Trash2Icon />
              </Button>
            </div>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setOpen(true)}>Save current filters as view</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save view</DialogTitle>
            <DialogDescription>Keeps the current filters and sort under a name.</DialogDescription>
          </DialogHeader>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="View name" aria-label="View name" onKeyDown={(e) => e.key === "Enter" && name.trim() && save()} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!name.trim() || pending} onClick={save}>
              Save view
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
