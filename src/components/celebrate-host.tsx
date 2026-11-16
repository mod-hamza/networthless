"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { Anim, type AnimName } from "@/components/anim/lottie";
import { onCelebrate, type CelebrateKind } from "@/components/celebrate";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

const MAP: Record<CelebrateKind, AnimName> = { confetti: "confetti-burst", coin: "coin-drop" };

export function CelebrateHost() {
  const reduced = useReducedMotion();
  const [active, setActive] = useState<{ id: number; kind: CelebrateKind } | null>(null);

  useEffect(() => {
    let n = 0;
    return onCelebrate((kind) => {
      if (!reduced) setActive({ id: ++n, kind });
    });
  }, [reduced]);

  return (
    <AnimatePresence>
      {active ? (
        <motion.div
          key={active.id}
          className="pointer-events-none fixed inset-0 z-[100] grid place-items-center"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          aria-hidden
        >
          <Anim name={MAP[active.kind]} size={360} onComplete={() => setActive(null)} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
