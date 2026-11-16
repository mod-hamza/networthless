"use client";

import { useEffect } from "react";
import { useHydratedPrivacy } from "@/components/money";

/** Matches currency-like amounts: 1,234.56  $12  AED 50  12.5 USD. */
const AMOUNT = /(?:[$€£¥₹]\s?|\b[A-Z]{3}\s)?\d[\d.,\s]*\d(?:\s?[A-Z]{3}\b)?|(?:[$€£¥₹]\s?)\d/g;

/** Mask amounts in document.title while privacy mode is on. Restores the original title when off. */
export function usePrivacyTitle(): void {
  const { hydrated, hidden } = useHydratedPrivacy();
  useEffect(() => {
    if (!hydrated) return;
    const titleEl = document.querySelector("title");
    if (!titleEl) return;
    let original = document.title;
    let applying = false;
    const mask = () => {
      applying = true;
      document.title = original.replace(AMOUNT, "••••");
      applying = false;
    };
    if (!hidden) return;
    mask();
    const obs = new MutationObserver(() => {
      if (applying) return;
      original = document.title;
      mask();
    });
    obs.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => {
      obs.disconnect();
      document.title = original;
    };
  }, [hydrated, hidden]);
}
