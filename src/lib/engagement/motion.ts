// Motion that comes again and again: the text effects of cards. One clock for the whole
// page, which wakes up only when a card is due and has nothing to do in between. A card
// moves for about half a second every five to seven seconds, each at its own time. No
// React render, no request, no animation that is always running.
//
// It waits while the page is hidden, the card is out of sight, somebody types or drags,
// or votes are counted. Afterwards it goes on; what was missed is not made up for.

import type { EffectId } from "./catalog";
import { onPlayfulPrefs, playfulPrefs } from "./prefs";

export const MIN_PERIOD_MS = 5_000;
export const MAX_PERIOD_MS = 7_000;
/** More than this never move at once; the others wait for their turn. */
export const AT_ONCE = 3;
const WAIT_MS = 350;
/** Until the first one after the page has come to rest. */
const SETTLE_MS = 600;

/** No effects of a card: the thought bubbles of an empty column float, and the rocket hovers over its way. */
type Extra = "float" | "hover";
type Moving = Exclude<EffectId, "none"> | Extra;
const EASE = "cubic-bezier(.35,0,.25,1)";
const GESTURES: Record<Moving, { ms: number; frames: Keyframe[] }> = {
  pulse: { ms: 480, frames: [{ transform: "none" }, { transform: "scale(1.045)", offset: 0.4 }, { transform: "none" }] },
  wave: { ms: 360, frames: [{ transform: "none" }, { transform: "translateY(-4px)", offset: 0.45 }, { transform: "none" }] },
  wobble: {
    ms: 520,
    frames: [
      { transform: "none" },
      { transform: "rotate(-1.4deg) translateX(-1px)", offset: 0.2 },
      { transform: "rotate(1.2deg) translateX(1px)", offset: 0.45 },
      { transform: "rotate(-.7deg)", offset: 0.7 },
      { transform: "none" },
    ],
  },
  float: { ms: 1_800, frames: [{ transform: "none" }, { transform: "translateY(-3px)", offset: 0.5 }, { transform: "none" }] },
  hover: { ms: 1_800, frames: [{ transform: "none" }, { transform: "translateY(-1.5px)", offset: 0.5 }, { transform: "none" }] },
  emphasis: { ms: 540, frames: [{ transform: "none" }, { transform: "translateX(3px) scale(1.03)", offset: 0.35 }, { transform: "translateX(3px) scale(1.03)", offset: 0.6 }, { transform: "none" }] },
};
/** The whole wave: from the first word to the last one back in place. */
const WAVE_MS = 550;

interface Entry {
  node: HTMLElement;
  effect: Moving;
  /** From the id, so that two cards seldom move together and nobody has to agree on it. */
  seed: number;
  period: number;
  due: number;
  visible: boolean;
  playing: Animation[];
}

const entries = new Map<HTMLElement, Entry>();
const holds = new Set<symbol>();
let timer: ReturnType<typeof setTimeout> | null = null;
let observer: IntersectionObserver | null = null;
let less: MediaQueryList | null = null;
let stopListening: (() => void) | null = null;

export const lessMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

const mayMove = () => !holds.size && document.visibilityState !== "hidden" && !lessMotion() && !playfulPrefs().still;

/** A number that is always the same for the same text. */
export function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Plays the effect once. */
export function gesture(node: HTMLElement, effect: EffectId | Extra): Animation[] {
  if (effect === "none" || typeof node.animate !== "function") return [];
  const { ms, frames } = GESTURES[effect];
  const words = effect === "wave" ? node.querySelectorAll<HTMLElement>("[data-word]") : [];
  if (words.length > 1) {
    const step = (WAVE_MS - ms) / (words.length - 1);
    return [...words].map((word, i) => word.animate(frames, { duration: ms, delay: i * step, easing: EASE }));
  }
  return [node.animate(frames, { duration: ms, easing: EASE })];
}

function stop(entry: Entry) {
  entry.playing.forEach((a) => a.cancel());
  entry.playing = [];
}

function plan() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!entries.size || !mayMove()) return;
  let next = Infinity;
  entries.forEach((e) => { if (e.visible && e.due < next) next = e.due; });
  if (next < Infinity) timer = setTimeout(tick, Math.max(0, next - performance.now()));
}

function tick() {
  const now = performance.now();
  let moving = 0;
  entries.forEach((e) => { if (e.playing.some((a) => a.playState === "running")) moving++; });
  [...entries.values()].filter((e) => e.visible && e.due <= now).sort((a, b) => a.due - b.due).forEach((e) => {
    if (moving >= AT_ONCE) return void (e.due = now + WAIT_MS);
    moving++;
    e.due = Math.max(e.due + e.period, now + MIN_PERIOD_MS);
    e.playing = gesture(e.node, e.effect);
  });
  plan();
}

const first = (e: Entry) => performance.now() + SETTLE_MS + (e.seed % (e.period - SETTLE_MS));

/** Something has changed about whether things may move. */
function refresh() {
  if (mayMove()) entries.forEach((e) => { if (e.due < performance.now()) e.due = first(e); });
  else entries.forEach(stop);
  plan();
}

function listen() {
  less = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  less?.addEventListener?.("change", refresh);
  document.addEventListener("visibilitychange", refresh);
  const offPrefs = onPlayfulPrefs(refresh);
  observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((seen) => {
    seen.forEach(({ target, isIntersecting }) => {
      const entry = entries.get(target as HTMLElement);
      if (!entry || entry.visible === isIntersecting) return;
      entry.visible = isIntersecting;
      if (!isIntersecting) stop(entry);
      else if (entry.due < performance.now() || !entry.playing.length) entry.due = first(entry);
    });
    plan();
  });
  stopListening = () => {
    less?.removeEventListener?.("change", refresh);
    document.removeEventListener("visibilitychange", refresh);
    offPrefs();
    observer?.disconnect();
    observer = null;
  };
}

/** From now on the text in `node` moves with its effect. Returns how to end it. */
export function watchEffect(node: HTMLElement, id: string, effect: EffectId | Extra) {
  if (effect === "none") return () => {};
  if (!entries.size) listen();
  const seed = hash(id);
  const period = MIN_PERIOD_MS + ((seed >>> 8) % (MAX_PERIOD_MS - MIN_PERIOD_MS));
  const entry: Entry = { node, effect, seed, period, due: 0, visible: !observer, playing: [] };
  entry.due = first(entry);
  entries.set(node, entry);
  observer?.observe(node);
  if (entry.visible) plan();
  return () => {
    stop(entry);
    entries.delete(node);
    observer?.unobserve(node);
    if (entries.size) return;
    if (timer) clearTimeout(timer);
    timer = null;
    stopListening?.();
    stopListening = null;
  };
}

/** Somebody has just chosen the effect of this text: they see it now, and then as often as always. */
export function showNow(node: HTMLElement) {
  const entry = entries.get(node);
  if (!entry || lessMotion()) return;
  stop(entry);
  entry.playing = gesture(node, entry.effect);
  entry.due = performance.now() + entry.period;
  plan();
}

/** Nothing moves until the returned function is called. */
export function holdMotion() {
  const hold = Symbol();
  holds.add(hold);
  refresh();
  return () => { if (holds.delete(hold)) refresh(); };
}

/** For what has no end of its own, such as typing: nothing moves until it has been quiet for a moment. */
export const QUIET_AFTER_MS = 1_500;
let release: (() => void) | null = null;
let quiet: ReturnType<typeof setTimeout> | null = null;
export function restMotion() {
  if (quiet) clearTimeout(quiet);
  release ??= holdMotion();
  quiet = setTimeout(endRest, QUIET_AFTER_MS);
}
export function endRest() {
  if (quiet) clearTimeout(quiet);
  quiet = null;
  release?.();
  release = null;
}

/** For tests and measurements. */
export const motionState = () => ({ watched: entries.size, waiting: timer !== null, held: holds.size });

const WAVE_WORDS = 8;
// Scripts in which a word can stand in a box of its own without changing how it looks or
// where a line may end.
const PLAIN_WORD = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}'’.,!?…:;"“”()]{1,24}$/u;

/** A few words, spread over the text, that make the wave. Null: the text moves as one. */
export function waveParts(text: string): { text: string; moves: boolean }[] | null {
  const parts = text.split(/(\s+)/);
  const able = parts.flatMap((p, i) => (PLAIN_WORD.test(p) ? [i] : []));
  if (able.length < 2) return null;
  const n = Math.min(WAVE_WORDS, able.length);
  const moving = new Set(Array.from({ length: n }, (_, i) => able[Math.round((i * (able.length - 1)) / (n - 1))]));
  // What stands still between two of them stays one piece.
  const joined: { text: string; moves: boolean }[] = [];
  parts.forEach((p, i) => {
    const moves = moving.has(i);
    if (!moves && joined.length && !joined.at(-1)!.moves) joined.at(-1)!.text += p;
    else if (p) joined.push({ text: p, moves });
  });
  return joined;
}
