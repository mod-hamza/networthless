"use client";

import { motion } from "motion/react";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { registerCommand } from "@/components/command-registry";
import { QuickAddSlot } from "@/components/quick-add-slot";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

export const QUICK_ADD_EVENT = "nw:quick-add";
/** Open the quick-add sheet from anywhere. */
export const openQuickAdd = () => window.dispatchEvent(new Event(QUICK_ADD_EVENT));

export function Fab() {
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(QUICK_ADD_EVENT, on);
    const off = registerCommand({ id: "quick-add", label: "Quick add", group: "Create", icon: PlusIcon, keywords: ["new", "transaction"], run: openQuickAdd });
    return () => {
      window.removeEventListener(QUICK_ADD_EVENT, on);
      off();
    };
  }, []);

  return (
    <>
      <motion.button
        type="button"
        aria-label="Quick add"
        onClick={() => setOpen(true)}
        whileHover={reduced ? undefined : { rotate: [0, -12, 12, -8, 8, 0], scale: 1.06, transition: { duration: 0.5 } }}
        whileTap={reduced ? undefined : { scale: 0.92 }}
        className="fixed bottom-20 right-4 z-40 grid size-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:bottom-6 md:right-6"
      >
        <PlusIcon className="size-5" />
      </motion.button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto pb-6">
          <SheetHeader>
            <SheetTitle>Quick add</SheetTitle>
            <SheetDescription>Log it before you forget you spent it.</SheetDescription>
          </SheetHeader>
          <QuickAddSlot onDone={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
