export type CelebrateKind = "confetti" | "coin";
type Listener = (kind: CelebrateKind) => void;

const listeners = new Set<Listener>();

/** Subscribe to celebrations. Used by <CelebrateHost/>. Returns unsubscribe. */
export function onCelebrate(l: Listener): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/**
 * Fire a one-shot fullscreen overlay animation. No-op when <CelebrateHost/> is not mounted
 * or when the user prefers reduced motion. Client code only.
 *   celebrate("confetti")  goal reached
 *   celebrate("coin")      budget under / transaction saved
 */
export function celebrate(kind: CelebrateKind = "confetti"): void {
  for (const l of listeners) l(kind);
}
