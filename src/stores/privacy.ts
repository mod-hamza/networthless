"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

type PrivacyState = { hidden: boolean; toggle: () => void; set: (v: boolean) => void };

/** Privacy mode: when `hidden`, <Money> renders as masked dots. Persisted in localStorage. */
export const usePrivacy = create<PrivacyState>()(
  persist(
    (set) => ({
      hidden: false,
      toggle: () => set((s) => ({ hidden: !s.hidden })),
      set: (hidden) => set({ hidden }),
    }),
    { name: "nw-privacy", skipHydration: true },
  ),
);
