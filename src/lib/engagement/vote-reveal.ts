// The end of voting, as everybody sees it who was there: the board stays, the totals count
// up from zero, the topics go to their places, and the discussion begins with the first one.
// The totals are the ones the database gave out after it had closed the voting; nothing here
// is estimated. One clock for all of it, and no React render per frame.

import { usePresenceStore } from "@/lib/store/presence-store";
import { lessMotion } from "./motion";

export const HOLD_MS = 120;
export const COUNTED_MS = 850;
export const PLACED_MS = 1_350;
export const DONE_MS = 1_650;
/** Less motion: the result as it is, long enough to be seen. */
export const STILL_MS = 1_400;
/** The totals take longer than this: the discussion does not wait for them. */
export const RESULTS_WITHIN_MS = 4_000;
/** So many topics move at most; on a full board the others are simply in their places. */
export const MOST_MOVING = 24;
/** Older than this, and somebody comes back to a page that slept. */
const LIVE_WITHIN_MS = 30_000;

/** Whether this page was there when voting ended: open, in view and connected. */
export function sawVotingEnd(startedAt: string | null | undefined) {
  return (
    document.visibilityState !== "hidden" &&
    usePresenceStore.getState().presence === "synced" &&
    !(startedAt && Date.now() - Date.parse(startedAt) > LIVE_WITHIN_MS)
  );
}

const easeOut = (p: number) => 1 - (1 - p) ** 3;
/** What a counter shows at a moment of the clock: never more than its total, exactly it at the end. */
export const countAt = (total: number, ms: number) =>
  Math.round(total * easeOut(Math.min(1, Math.max(0, (ms - HOLD_MS) / (COUNTED_MS - HOLD_MS)))));

interface Reveal {
  board: HTMLElement;
  totals: Map<string, number>;
  /** Puts the topics into their final order, at once. */
  reorder: () => void;
  done: () => void;
}

/** Returns how to end it. After `done`, or after it was ended, nothing more happens. */
export function playVoteReveal({ board, totals, reorder, done }: Reveal) {
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const moves: Animation[] = [];
  const topics = () => [...board.querySelectorAll<HTMLElement>("[data-topic]")];
  const counters = topics().flatMap((el) => {
    const node = el.querySelector<HTMLElement>("[data-count]");
    return node ? [{ node, total: totals.get(el.dataset.topic!) ?? 0, shown: 0 }] : [];
  });
  const show = (ms: number) => counters.forEach((c) => {
    const n = countAt(c.total, ms);
    if (n === c.shown) return;
    c.shown = n;
    c.node.textContent = String(n);
  });
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onHidden);
    moves.forEach((a) => a.cancel());
  };
  const finish = () => { stop(); done(); };
  const onHidden = () => { if (document.visibilityState === "hidden") finish(); };
  document.addEventListener("visibilitychange", onHidden);

  if (lessMotion()) {
    show(DONE_MS);
    reorder();
    timer = setTimeout(finish, STILL_MS);
    return stop;
  }

  const place = () => {
    const before = new Map(topics().map((el) => [el.dataset.topic!, el.getBoundingClientRect()]));
    reorder();
    const now = topics().map((el) => ({ el, from: before.get(el.dataset.topic!)!, to: el.getBoundingClientRect() }));
    const inView = (r: DOMRect) => r.bottom > 0 && r.top < innerHeight;
    now.filter(({ from, to }) => from && (inView(from) || inView(to)) && (from.left !== to.left || from.top !== to.top))
      .slice(0, MOST_MOVING)
      .forEach(({ el, from, to }) => moves.push(el.animate(
        [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: "none" }],
        { duration: PLACED_MS - COUNTED_MS, easing: "cubic-bezier(.45,0,.15,1)" },
      )));
  };
  let startedAt: number | null = null;
  const tick = (now: number) => {
    startedAt ??= now;
    const ms = now - startedAt;
    show(ms);
    if (ms < COUNTED_MS) return void (frame = requestAnimationFrame(tick));
    place();
    timer = setTimeout(finish, DONE_MS - COUNTED_MS);
  };
  frame = requestAnimationFrame(tick);
  return stop;
}
