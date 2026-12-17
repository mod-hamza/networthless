"use client";

import { ChatLauncher } from "@/components/agent/chat-launcher";
import { CelebrateHost } from "@/components/celebrate-host";
import { CommandPalette } from "@/components/command-palette";
import { Fab } from "@/components/fab";
import { usePrivacyTitle } from "@/hooks/use-privacy-title";

/** Client-only singletons for the (app) layout. */
export function AppShellClient() {
  usePrivacyTitle();
  return (
    <>
      <CommandPalette />
      <Fab />
      <ChatLauncher />
      <CelebrateHost />
    </>
  );
}
