// Things that may wait until the page has nothing more urgent to do.

import { startTransition, useCallback, useEffect, useState } from "react";

/** Safari has no idle callbacks: there it is a moment later. */
export function whenQuiet(run: () => void, timeout: number) {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 30);
  return () => clearTimeout(id);
}

const AT_ONCE = 3;
// Below the screen a little; above it everything, because a page can be scrolled
// past at once, or open that way.
const NEAR = "1000000px 0px 240px 0px";

let observer: IntersectionObserver | null = null;
let planned = false;
let near: Element[] = [];
const waiting = new Map<Element, () => void>();
/** Whose turn has come. They keep it when a card moves to another place on the board. */
const drawn = new Set<string>();
let onBoard = 0;

function plan() {
  if (planned || !near.length) return;
  planned = true;
  whenQuiet(next, 200);
}

function next() {
  planned = false;
  const now = near.splice(0, AT_ONCE);
  startTransition(() => now.forEach((node) => waiting.get(node)?.()));
  plan();
}

function watch(node: Element, show: () => void) {
  observer ??= new IntersectionObserver((entries) => {
    const come = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
    come.forEach((e) => { observer?.unobserve(e.target); near.push(e.target); });
    plan();
    // `scrollMargin`: the board scrolls inside the page.
  }, { rootMargin: NEAR, scrollMargin: NEAR } as IntersectionObserverInit);
  waiting.set(node, show);
  observer.observe(node);
  return () => {
    observer?.unobserve(node);
    waiting.delete(node);
    near = near.filter((n) => n !== node);
  };
}

/**
 * Whether the part of a card that can wait is drawn: when it is on screen or a little
 * below, a few at a time, so that a click in between is answered at once. Put `place`
 * on what stands there until then. Without an IntersectionObserver it is drawn at once.
 */
export function useItsTurn(id: string) {
  const [turn, setTurn] = useState(() => typeof IntersectionObserver === "undefined" || drawn.has(id));
  const place = useCallback((node: Element | null) => {
    if (!node) return;
    return watch(node, () => { drawn.add(id); setTurn(true); });
  }, [id]);
  useEffect(() => {
    onBoard++;
    return () => { if (--onBoard === 0) drawn.clear(); };
  }, []);
  return { turn, place };
}
