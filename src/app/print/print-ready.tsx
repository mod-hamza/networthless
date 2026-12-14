"use client";

import { useEffect } from "react";
import { usePrivacy } from "@/stores/privacy";

declare global {
  interface Window {
    __READY?: boolean;
  }
}

/**
 * Signals the PDF renderer. Sets window.__READY once privacy has rehydrated and `charts` canvases
 * have been drawn (charts run without animation under the renderer's reduced-motion setting).
 * `mask` forces privacy mode so every <Money/> renders masked.
 */
export function PrintReady({ charts, mask }: { charts: number; mask: boolean }) {
  useEffect(() => {
    window.__READY = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.__READY = true;
    };
    void Promise.resolve(usePrivacy.persist.rehydrate()).then(() => {
      if (mask) usePrivacy.getState().set(true);
    });
    const started = Date.now();
    const timer = setInterval(() => {
      const drawn = document.querySelectorAll("canvas").length;
      const waited = Date.now() - started;
      if ((drawn >= charts && waited > 800) || waited > 15_000) {
        clearInterval(timer);
        // One more beat so the last frame is painted.
        setTimeout(finish, 400);
      }
    }, 150);
    return () => clearInterval(timer);
  }, [charts, mask]);
  return null;
}
