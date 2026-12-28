// How this browser shows the playful parts. Nobody else's view changes.

import { useSyncExternalStore } from "react";

const KEY = "retronot:playful";
export type PlayfulPrefs = { plainCards: boolean; liveReactions: boolean; /** Nothing moves again and again. */ still: boolean };
const DEFAULTS: PlayfulPrefs = { plainCards: false, liveReactions: true, still: false };

let cached: PlayfulPrefs | null = null;
const listeners = new Set<() => void>();

function read(): PlayfulPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<PlayfulPrefs> | null;
    return {
      plainCards: saved?.plainCards === true,
      liveReactions: saved?.liveReactions !== false,
      still: saved?.still === true,
    };
  } catch {
    return DEFAULTS;
  }
}

export const playfulPrefs = () => (cached ??= read());

export function setPlayfulPref(change: Partial<PlayfulPrefs>) {
  cached = { ...playfulPrefs(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // Not kept, but it applies until the page is closed.
  }
  listeners.forEach((l) => l());
}

// Another tab changed it.
const onStorage = (e: StorageEvent) => {
  if (e.key !== KEY && e.key !== null) return;
  cached = null;
  listeners.forEach((l) => l());
};

/** Every card listens, so they share one listener on the window. */
function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

export { subscribe as onPlayfulPrefs };
export const usePlayfulPrefs = () => useSyncExternalStore(subscribe, playfulPrefs, () => DEFAULTS);
