"use client";

import { EyeOffIcon, MoonIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { useRegisteredCommands, registerCommand, type PaletteCommand } from "@/components/command-registry";
import { NAV_ITEMS } from "@/components/nav";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePrivacy } from "@/stores/privacy";

export { registerCommand };
export type { PaletteCommand };

const SHORTCUTS: [string, string][] = [
  ["Ctrl/Cmd + K", "Command palette"],
  ["Shift + H", "Toggle privacy mode"],
  ["?", "This list"],
  ["Esc", "Close dialogs"],
];

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function CommandPalette() {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const togglePrivacy = usePrivacy((s) => s.toggle);
  const registered = useRegisteredCommands();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      } else if (e.shiftKey && e.key === "H") {
        e.preventDefault();
        togglePrivacy();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePrivacy]);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const groups = new Map<string, PaletteCommand[]>();
  for (const c of registered) groups.set(c.group ?? "Actions", [...(groups.get(c.group ?? "Actions") ?? []), c]);

  return (
    <>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder="Type a command. Or a regret." />
        <CommandList>
          <CommandEmpty>Nothing matches. Join the club.</CommandEmpty>
          <CommandGroup heading="Go to">
            {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
              <CommandItem key={href} value={`go ${label}`} onSelect={() => run(() => router.push(href))}>
                <Icon /> {label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Settings">
            <CommandItem value="toggle dark mode theme" onSelect={() => run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))}>
              <MoonIcon /> Toggle dark mode
            </CommandItem>
            <CommandItem value="toggle privacy hide amounts" onSelect={() => run(togglePrivacy)}>
              <EyeOffIcon /> Toggle privacy mode <CommandShortcut>Shift+H</CommandShortcut>
            </CommandItem>
          </CommandGroup>
          {[...groups].map(([name, cmds]) => (
            <CommandGroup key={name} heading={name}>
              {cmds.map((c) => (
                <CommandItem key={c.id} value={`${c.label} ${(c.keywords ?? []).join(" ")}`} onSelect={() => run(c.run)}>
                  {c.icon ? <c.icon /> : <PlusIcon />} {c.label}
                  {c.shortcut ? <CommandShortcut>{c.shortcut}</CommandShortcut> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>Faster than thinking about your balance.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {SHORTCUTS.map(([k, d]) => (
              <div key={k} className="contents">
                <dt>
                  <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{k}</kbd>
                </dt>
                <dd className="text-muted-foreground">{d}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}
