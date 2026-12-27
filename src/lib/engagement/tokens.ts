// A vote on its way: a coin that goes from the tray to the card, or back. Drawn above the
// page, for a moment, and only on this screen. The vote itself does not wait for it.

import { lessMotion } from "./motion";

export const FLIGHT_MS = 200;
const AT_ONCE = 6;
const flying = new Map<HTMLElement, Animation>();

export function flyToken(from: Element | null | undefined, to: Element | null | undefined) {
  if (!from || !to || lessMotion() || flying.size >= AT_ONCE || typeof document.body.animate !== "function") return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const coin = document.createElement("span");
  coin.className = "vote-token vote-token-flying";
  coin.setAttribute("aria-hidden", "true");
  document.body.append(coin);
  const at = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];
  const [x, y] = at(a);
  const [toX, toY] = at(b);
  const animation = coin.animate(
    [
      { transform: `translate(${x}px, ${y}px)` },
      { transform: `translate(${x + (toX - x) * 0.55}px, ${Math.min(y, toY) + (Math.max(y, toY) - Math.min(y, toY)) * 0.35 - 14}px) scale(1.25)`, offset: 0.55 },
      { transform: `translate(${toX}px, ${toY}px) scale(.8)` },
    ],
    { duration: FLIGHT_MS, easing: "cubic-bezier(.3,.1,.3,1)" },
  );
  flying.set(coin, animation);
  const land = () => { flying.delete(coin); coin.remove(); };
  animation.onfinish = land;
  animation.oncancel = land;
}

export const cancelFlights = () => [...flying.values()].forEach((a) => a.cancel());
