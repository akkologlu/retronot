import { useEffect, useRef, useState } from "react";

// Text that was typed but not saved, carried over a reload the user asked for.
// It is written only for that reload, into this tab's own storage, and removed
// as soon as the reloaded page has it.

const KEEP = "retronot:keep-text";
const MAX_AGE_MS = 10 * 60_000;
const storageKey = (key: string) => `${KEEP}:${key}`;

function read<T>(key: string): T | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(storageKey(key)) ?? "null");
    return kept && Date.now() - kept.at < MAX_AGE_MS ? (kept.value as T) : null;
  } catch {
    return null;
  }
}

/** What was kept under `key` right before the reload, if there was one. */
export function useKeptText<T>(key: string): T | null {
  const [kept] = useState(() => read<T>(key));
  useEffect(() => {
    try {
      sessionStorage.removeItem(storageKey(key));
    } catch {
      // Without storage there was nothing to remove.
    }
  }, [key]);
  return kept;
}

/** Keeps what `current` returns when the reload comes; null: nothing to keep. */
export function useKeepText(key: string, current: () => unknown) {
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });
  useEffect(() => {
    const keep = (event: Event) => {
      const value = latest.current();
      if (value === null) return;
      try {
        sessionStorage.setItem(storageKey(key), JSON.stringify({ at: Date.now(), value }));
      } catch {
        event.preventDefault();
      }
    };
    window.addEventListener(KEEP, keep);
    return () => window.removeEventListener(KEEP, keep);
  }, [key]);
}

/** Reloads the page. Does nothing and returns false if unsent text could not be kept. */
export function reloadKeepingText(reload = () => window.location.reload()): boolean {
  if (!window.dispatchEvent(new Event(KEEP, { cancelable: true }))) return false;
  reload();
  return true;
}
