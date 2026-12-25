// An animated reaction plays once when it arrives, and when somebody points at
// it. Only a few play at the same time; the others just appear.

import type { AnimatedReactionId } from "./catalog";

export const MAX_PLAYING = 4;
export const PLAY_MS = 1_800;

const players = new Map<string, () => void>();
let playing = 0;

/** Takes one of the places, and gives it back after PLAY_MS. */
export function takePlace() {
  if (playing >= MAX_PLAYING) return false;
  playing++;
  setTimeout(() => playing--, PLAY_MS);
  return true;
}

const keyOf = (cardId: string, reaction: AnimatedReactionId) => `${cardId}:${reaction}`;

/** The chip on screen that shows this reaction. */
export function onArrival(cardId: string, reaction: AnimatedReactionId, play: () => void) {
  const key = keyOf(cardId, reaction);
  players.set(key, play);
  return () => {
    if (players.get(key) === play) players.delete(key);
  };
}

/** After the chip had the time to appear. */
export function playArrival(cardId: string, reaction: AnimatedReactionId) {
  setTimeout(() => players.get(keyOf(cardId, reaction))?.(), 50);
}
