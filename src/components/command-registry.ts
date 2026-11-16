import type { ComponentType } from "react";
import { useSyncExternalStore } from "react";

export type PaletteCommand = {
  id: string;
  label: string;
  /** Group heading in the palette. Default "Actions". */
  group?: string;
  icon?: ComponentType;
  /** Display hint only, e.g. "Shift+H". */
  shortcut?: string;
  /** Extra search terms. */
  keywords?: string[];
  run: () => void;
};

let commands: readonly PaletteCommand[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

/** Add a command to the palette. Re-registering an id replaces it. Returns unregister. */
export function registerCommand(cmd: PaletteCommand): () => void {
  commands = [...commands.filter((c) => c.id !== cmd.id), cmd];
  emit();
  return () => {
    commands = commands.filter((c) => c !== cmd);
    emit();
  };
}

export function useRegisteredCommands(): readonly PaletteCommand[] {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => commands,
    () => commands,
  );
}
