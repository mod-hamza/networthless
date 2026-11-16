"use client";

import { animate } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

/** Tween a number toward `target`. Returns target immediately under reduced motion. */
export function useCountUp(target: number, duration = 0.6): number {
  const reduced = useReducedMotion();
  const [value, setValue] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (reduced) return;
    const controls = animate(from.current, target, {
      duration,
      ease: "easeOut",
      onUpdate: (v) => {
        from.current = v;
        setValue(v);
      },
    });
    return () => controls.stop();
  }, [target, duration, reduced]);
  return reduced ? target : value;
}
