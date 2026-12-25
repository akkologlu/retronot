// Reactions that float over the screen once and are gone. Nothing is stored:
// whoever is not looking misses them, and reconnecting brings none back.
//
// The allowance of the sender is kept by the sender's own page. Somebody who
// changes their page can ignore it, so every page also limits what it shows:
// a few at a time, a short queue, and the rest is dropped.

import type { LiveReactionId } from "./catalog";

export const BURST = 3;
export const REFILL_MS = 2_000;

/** Up to this many people one more comes every `REFILL_MS`; twice as many people wait twice as long. */
export const SMALL_GROUP = 8;
export const refillMs = (people: number) => REFILL_MS * Math.max(1, people / SMALL_GROUP);

/** `BURST` at once, then one more every `refillMs`. */
export function createAllowance(people: () => number = () => 1, now: () => number = Date.now) {
  let tokens = BURST;
  let at = now();
  return () => {
    const t = now();
    tokens = Math.min(BURST, tokens + (t - at) / refillMs(people()));
    at = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

/** On screen at the same time, waiting, and the shortest time between two. */
export const MAX_FLOATING = 12;
export const MAX_WAITING = 8;
export const GAP_MS = 90;

export type Floating = { id: number; reaction: LiveReactionId; lane: number };
type Listener = (floating: Floating[]) => void;

export function createLiveEffects(lanes = 6) {
  let floating: Floating[] = [];
  let waiting: LiveReactionId[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextId = 0;
  let listener: Listener | null = null;

  const next = () => {
    timer = null;
    if (!waiting.length || floating.length >= MAX_FLOATING) return;
    const reaction = waiting.shift()!;
    const id = ++nextId;
    // Neighbours start in different lanes, so that a burst stays readable.
    floating = [...floating, { id, reaction, lane: (id * 5) % lanes }];
    listener?.(floating);
    timer = setTimeout(next, GAP_MS);
  };
  const pump = () => { if (!timer) next(); };

  return {
    /** `own`: goes first, so that the sender always sees it at once. */
    show(reaction: LiveReactionId, own = false) {
      if (!listener) return;
      if (own) {
        waiting.unshift(reaction);
        if (floating.length >= MAX_FLOATING) floating = floating.slice(1);
      } else if (waiting.length < MAX_WAITING && !(waiting.length > 2 && waiting.at(-1) === reaction)) {
        waiting.push(reaction);
      }
      pump();
    },
    done(id: number) {
      floating = floating.filter((f) => f.id !== id);
      listener?.(floating);
      pump();
    },
    /** Without a listener nothing is shown and nothing waits. */
    listen(to: Listener) {
      listener = to;
      return () => {
        if (listener !== to) return;
        listener = null;
        floating = [];
        waiting = [];
        if (timer) clearTimeout(timer);
        timer = null;
      };
    },
  };
}

export const liveEffects = createLiveEffects();
