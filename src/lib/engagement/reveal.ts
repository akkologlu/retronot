// The moment the designs of the cards become visible for everybody: each plays
// once. Started by the move from writing to grouping, and by nothing else.
//
// The board comes first. The browser says which cards are really on screen after
// it has drawn them, and nothing moves before the page has a quiet moment. How
// long the board took to draw tells how fast this device is: a slow one plays
// fewer cards, all at once and with one layer each.

import { useEffect, useState } from "react";
import { textsAreOpen } from "@/lib/board-cards";
import { useRetroStore } from "@/lib/store/retro-store";
import { playfulPrefs } from "./prefs";
import { whenQuiet } from "./quiet";
import { useEngagementStore } from "./store";
import { themeOf } from "./catalog";

/** So many cards play; the others are simply there. */
export const MAX_REVEALED = 6;
export const MAX_REVEALED_SLOW = 3;
/** Drawing the board took longer than this: a slow device, or a busy one. */
export const SLOW_AFTER_MS = 120;
/** No quiet moment for so long, and it is over: nothing moves. */
export const TOO_LATE_MS = 2_500;
/** Matches the animations in engagement.css, with the last card's delay. */
export const REVEAL_MS = 1_500;
/** The designs of the others are read when the phase changes. That long they may take. */
const WAIT_MS = 4_000;

const lessMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

let timer: ReturnType<typeof setTimeout> | undefined;
let stopWaiting: (() => void) | undefined;
let stopLooking: (() => void) | undefined;

let drawingTook = 0;
export const boardTook = (ms: number) => { drawingTook = ms; };

/** From the first line of the board to its first picture. */
export function useDrawingTime() {
  const [startedAt] = useState(() => performance.now());
  useEffect(() => {
    let after: ReturnType<typeof setTimeout>;
    const frame = requestAnimationFrame(() => { after = setTimeout(() => boardTook(performance.now() - startedAt)); });
    return () => { cancelAnimationFrame(frame); clearTimeout(after); };
  }, [startedAt]);
}

/** The designed ones of these cards that are on screen, from top to bottom, once each. */
function play(ids: string[]) {
  stopLooking?.();
  stopLooking = undefined;
  if (playfulPrefs().plainCards || lessMotion() || typeof IntersectionObserver === "undefined") return;
  const { cards, retro } = useRetroStore.getState();
  const themed = new Set(ids.filter((id) => themeOf(cards.find((c) => c.id === id)?.theme) !== "classic"));
  if (!themed.size) return;
  const startedAt = performance.now();
  const phase = retro?.phase;

  const look = () => {
    const places = [...document.querySelectorAll<HTMLElement>("[data-design]")].filter((e) => themed.has(e.dataset.design!));
    if (!places.length) return;
    const observer = new IntersectionObserver((entries) => {
      observer.disconnect();
      const seen = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left)
        .map((e) => (e.target as HTMLElement).dataset.design!);
      if (!seen.length) return;
      stopLooking = whenQuiet(() => {
        const took = performance.now() - startedAt;
        if (took > TOO_LATE_MS || useRetroStore.getState().retro?.phase !== phase) return;
        clearTimeout(timer);
        const slow = drawingTook > SLOW_AFTER_MS;
        useEngagementStore.setState({ reveal: seen.slice(0, slow ? MAX_REVEALED_SLOW : MAX_REVEALED), light: slow });
        timer = setTimeout(() => useEngagementStore.setState({ reveal: [] }), REVEAL_MS);
      }, TOO_LATE_MS);
    }, { threshold: 0.6 });
    places.forEach((e) => observer.observe(e));
    stopLooking = () => observer.disconnect();
  };
  // The cards may be drawn in this very moment: look at them in the next frame.
  const frame = requestAnimationFrame(look);
  stopLooking = () => cancelAnimationFrame(frame);
}

/** A few cards at once, such as those of the topic that comes up. */
export const playDesigns = play;

/** All cards of the board, as soon as their designs are here. */
export function revealBoard() {
  stopWaiting?.();
  const ready = () => {
    const { cards, retro } = useRetroStore.getState();
    return !retro || !textsAreOpen(retro.phase) || cards.every((c) => c.theme !== null);
  };
  const go = () => {
    stopWaiting?.();
    const { cards, retro } = useRetroStore.getState();
    if (retro?.phase === "group") play(cards.map((c) => c.id));
  };
  if (ready()) return go();
  const unsubscribe = useRetroStore.subscribe((state, prev) => {
    if ((state.cards !== prev.cards || state.retro !== prev.retro) && ready()) go();
  });
  const limit = setTimeout(go, WAIT_MS);
  stopWaiting = () => {
    unsubscribe();
    clearTimeout(limit);
    stopWaiting = undefined;
  };
}
