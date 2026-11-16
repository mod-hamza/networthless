"use client";

import { useEffect, useRef, useState } from "react";
import type { LottieHandle } from "lottie-react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";

type LottieMod = typeof import("lottie-react");
let modPromise: Promise<LottieMod> | null = null;
const loadMod = () => (modPromise ??= import("lottie-react"));

export const ANIM_NAMES = [
  "empty-wallet",
  "coin-drop",
  "confetti-burst",
  "loading-coin",
  "sad-piggy",
  "check-pop",
] as const;
export type AnimName = (typeof ANIM_NAMES)[number];

const cache = new Map<string, Promise<object>>();
function load(name: string): Promise<object> {
  let p = cache.get(name);
  if (!p) {
    p = fetch(`/lottie/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`lottie ${name}: ${r.status}`);
      return r.json() as Promise<object>;
    });
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return p;
}

/**
 * Lazy-loaded Lottie. Under prefers-reduced-motion renders one static frame (`staticFrame`, default 0).
 * Decorative by default (aria-hidden).
 */
export function Anim({
  name,
  loop = false,
  size = 96,
  className,
  staticFrame = 0,
  onComplete,
}: {
  name: AnimName;
  loop?: boolean;
  size?: number;
  className?: string;
  staticFrame?: number;
  onComplete?: () => void;
}) {
  const reduced = useReducedMotion();
  const [loaded, setLoaded] = useState<{ data: object; mod: LottieMod } | null>(null);
  const ref = useRef<LottieHandle>(null);

  useEffect(() => {
    let live = true;
    Promise.all([load(name), loadMod()])
      .then(([data, mod]) => live && setLoaded({ data, mod }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [name]);

  useEffect(() => {
    if (reduced && loaded && staticFrame > 0) ref.current?.seek(staticFrame);
  }, [reduced, loaded, staticFrame]);

  return (
    <div aria-hidden className={cn("shrink-0", className)} style={{ width: size, height: size }}>
      {loaded ? (
        <loaded.mod.Lottie
          lottieRef={ref}
          src={loaded.data}
          loop={reduced ? false : loop}
          autoplay={!reduced}
          subscriptions={onComplete ? { complete: onComplete } : undefined}
          style={{ width: size, height: size }}
        />
      ) : null}
    </div>
  );
}
