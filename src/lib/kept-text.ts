import { useEffect, useRef } from "react";
import type { ZodType } from "zod";
import type { Visit } from "@/lib/phase-visit";

// Text that was typed but not saved, carried over a reload the user asked for.
// It is written only for that reload, into this tab's own storage, and removed
// as soon as the reloaded page has it. It belongs to one person in one visit of
// a phase: another account in the same tab, or a later visit, never gets it.

const KEEP = "retronot:keep-text";
const MAX_AGE_MS = 10 * 60_000;

const storageKey = (userId: string, { id, phase, phase_started_at }: Visit) =>
  [KEEP, userId, id, phase, phase_started_at ? Date.parse(phase_started_at) : "none"].join(":");

/** What an entry holds, or null if it is too old or not one of ours. */
function parse(entry: string | null): unknown {
  try {
    const { at, value } = JSON.parse(entry ?? "null");
    const age = Date.now() - at;
    return age >= 0 && age < MAX_AGE_MS ? (value ?? null) : null;
  } catch {
    return null;
  }
}

/** Reads and removes the entry, and removes whatever has expired, whoever wrote it. */
function take(key: string): unknown {
  try {
    const value = parse(sessionStorage.getItem(key));
    for (const name of Object.keys(sessionStorage)) {
      if (name === key || (name.startsWith(`${KEEP}:`) && parse(sessionStorage.getItem(name)) === null))
        sessionStorage.removeItem(name);
    }
    return value;
  } catch {
    return null; // no storage, nothing kept
  }
}

interface KeptText<T> {
  /** Null while it is not known who is here: nothing is read or removed then. */
  userId: string | null;
  visit: Visit | null;
  schema: ZodType<T>;
  /** What to keep when the reload comes; null: nothing. */
  current: () => T | null;
  /** Called once with what was kept, as soon as user and visit are known. */
  restore: (kept: T) => void;
}

export function useKeptText<T>(options: KeptText<T>) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const { userId, visit } = options;
  const key = userId && visit ? storageKey(userId, visit) : null;
  useEffect(() => {
    if (key) {
      const kept = latest.current.schema.safeParse(take(key));
      if (kept.success) latest.current.restore(kept.data);
    }
    const keep = (event: Event) => {
      const value = latest.current.current();
      if (value === null) return;
      try {
        if (!key) throw new Error("Nobody to keep it for");
        sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), value }));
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
