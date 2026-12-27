// A card that joins a group: it goes there, the edges meet, and the group gives way a
// little. Only what is on this screen moves; what is grouped, and when, is decided
// without it. The next card can be taken at once, and what moves then stops.

import { useRetroStore } from "@/lib/store/retro-store";
import { lessMotion } from "./motion";

export const FUSION_MS = 240;
/** More cards than this at once: the board was read again, nobody grouped them. */
export const MOST_AT_ONCE = 3;
/** So far a card of somebody else comes from its old place; the board would cut off a longer way. */
const FROM_AFAR = 56;
/** Without the group by then, the card is not shown on its way any longer. */
const REACH_MS = 2_000;

type Place = { left: number; top: number };
const cardNode = (id: string) => document.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
const canMove = () => typeof document.body.animate === "function" && document.visibilityState !== "hidden" && !lessMotion();

const running = new Set<Animation>();
const run = (node: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) => {
  const animation = node.animate(frames, options);
  running.add(animation);
  animation.onfinish = animation.oncancel = () => running.delete(animation);
  return animation;
};

/** The card that was let go, on its way to the one it was dropped on, until the board has grouped them. */
let reaching: { id: string; ghost: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

export function letGo() {
  if (!reaching) return;
  clearTimeout(reaching.timer);
  reaching.ghost.remove();
  reaching = null;
}

/** Dropped at `from`, on the card or group `target`. */
export function reachFor(id: string, from: { x: number; y: number } | null, target: HTMLElement | null) {
  letGo();
  const node = cardNode(id);
  if (!node || !from || !target || !canMove()) return;
  const card = node.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-card");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.className = "fusion-ghost";
  ghost.style.cssText = `left:${from.x}px;top:${from.y}px;width:${card.width}px`;
  document.body.append(ghost);
  // Edge to edge below it, or above it if it was dropped on its upper half.
  const above = from.y + card.height / 2 < to.top + to.height / 2;
  const top = above ? to.top - card.height + 10 : to.bottom - 10;
  run(ghost, [{ transform: "none" }, { transform: `translate(${to.left - from.x}px, ${top - from.y}px)` }], { duration: 180, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" });
  reaching = { id, ghost, timer: setTimeout(letGo, REACH_MS) };
}

/**
 * Follows the board as long as it is open. `settle` is to be called after every change of
 * it, once it is drawn. Reads where the cards are only when one has changed its group.
 */
export function createFusion() {
  const moved = new Map<string, { from: Place; own: boolean }>();
  let several = 0;
  const unsubscribe = useRetroStore.subscribe(({ cards }, before) => {
    if (cards === before.cards || !before.cards.length) return;
    const groupOf = new Map(before.cards.map((c) => [c.id, c.group_id]));
    // Before React draws it: here the cards are still where they were.
    const joined = cards.filter((c) => groupOf.has(c.id) && c.group_id !== groupOf.get(c.id));
    if (!joined.length) return;
    several += joined.length;
    joined.forEach((c) => {
      const own = reaching?.id === c.id;
      const node = own ? reaching!.ghost : cardNode(c.id);
      if (!c.group_id || !node) return void moved.delete(c.id);
      const { left, top } = node.getBoundingClientRect();
      moved.set(c.id, { from: { left, top }, own });
      if (own) letGo();
    });
  });

  return {
    settle() {
      if (!moved.size && !several) return;
      const cards = [...moved];
      const many = several > MOST_AT_ONCE;
      moved.clear();
      several = 0;
      running.forEach((a) => a.cancel());
      if (many || !canMove()) return;
      const places = cards.flatMap(([id, { from, own }]) => {
        const node = cardNode(id);
        const to = node?.getBoundingClientRect();
        return node && to && to.bottom > 0 && to.top < innerHeight ? [{ node, own, x: from.left - to.left, y: from.top - to.top }] : [];
      });
      const groups = new Set<HTMLElement>();
      places.forEach(({ node, own, x, y }) => {
        const far = own ? 1 : Math.min(1, FROM_AFAR / (Math.hypot(x, y) || 1));
        run(node, [{ transform: `translate(${x * far}px, ${y * far}px)` }, { transform: "none" }], { duration: FUSION_MS * 0.7, easing: "cubic-bezier(.3,.7,.2,1)" });
        const group = node.closest<HTMLElement>("[data-group]");
        if (group) groups.add(group);
      });
      // When the edges have met.
      groups.forEach((g) => run(g, [{ transform: "none" }, { transform: "scale(.985,.975)", offset: 0.4 }, { transform: "scale(1.006,1.008)", offset: 0.75 }, { transform: "none" }], { duration: FUSION_MS * 0.55, delay: FUSION_MS * 0.45, easing: "ease-out" }));
    },
    stop() {
      unsubscribe();
      letGo();
      moved.clear();
      running.forEach((a) => a.cancel());
    },
  };
}
