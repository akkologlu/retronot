// The playful parts of a retro, apart from the retro store: a reaction or an
// answer must not make the whole board render again.

import { create } from "zustand";
import type { CardReactionId, Mood, MoodId, OwnWord, Poll, Recap, ThemeId, WordTotals } from "./catalog";

export interface CardReactions {
  /** The database numbers its answers; a lower number is older. */
  rev: number;
  counts: Partial<Record<CardReactionId, number>>;
  mine: CardReactionId[];
}

interface EngagementState {
  /** Null: not read yet, or not offered by this database. */
  mood: Mood | null;
  polls: Poll[] | null;
  reactions: Record<string, CardReactions> | null;
  /** What was chosen here and is not confirmed yet, by `mood`, `poll:<id>`, `theme:<card>` or `react:<card>:<id>`. */
  wishes: Record<string, unknown>;
  /** Cards that show their design with a short animation right now, in this order. */
  reveal: string[];
  /** A slow device: they play in the simplest way. */
  light: boolean;
  /** False once the database says that it has no reactions on cards. */
  reactionsOffered: boolean;
  /** The parts this database has; null while it has not been asked. */
  offers: readonly string[] | null;
  /** This page saw the check-in end: Team Mood is shown once, until it is put away. */
  moodNews: boolean;
  /** One's own word for the sprint; null until it was read, or where there is no such thing. */
  words: OwnWord | null;
  /** How often each word was chosen, the newest that arrived in any way. */
  wordTotals: WordTotals | null;
  /** Null: nothing to tell, or not known yet. */
  recap: Recap | null;
  /** The step of the rocket while people write; null where there is none. */
  build: number | null;
}

export const emptyEngagement: EngagementState = { mood: null, polls: null, reactions: null, wishes: {}, reveal: [], light: false, reactionsOffered: true, offers: null, moodNews: false, words: null, wordTotals: null, recap: null, build: null };

export const useEngagementStore = create<EngagementState>(() => emptyEngagement);

const { getState: get, setState: set } = useEngagementStore;

export function setWish(key: string, value: unknown) {
  const { [key]: before, ...rest } = get().wishes;
  if (value === undefined && before === undefined) return;
  set({ wishes: value === undefined ? rest : { ...rest, [key]: value } });
}

export const NO_REACTIONS: CardReactions = { rev: 0, counts: {}, mine: [] };

/** The reactions of a card as they look with what was just clicked here. */
export function withWishes(cardId: string, saved: CardReactions, wishes: Record<string, unknown>): CardReactions {
  const prefix = `react:${cardId}:`;
  const pending = Object.keys(wishes).filter((k) => k.startsWith(prefix));
  if (!pending.length) return saved;
  const counts = { ...saved.counts };
  const mine = new Set(saved.mine);
  pending.forEach((key) => {
    const id = key.slice(prefix.length) as CardReactionId;
    const on = wishes[key] === true;
    if (on === mine.has(id)) return;
    const n = (counts[id] ?? 0) + (on ? 1 : -1);
    if (n > 0) counts[id] = n;
    else delete counts[id];
    if (on) mine.add(id);
    else mine.delete(id);
  });
  return { rev: saved.rev, counts, mine: [...mine] };
}

/** Until the database has answered: yes. Whatever it does not know is then left out, or refused. */
export const useOffered = (part: "looks" | "own_name" | "volunteer") =>
  useEngagementStore((s) => !s.offers || s.offers.includes(part));
export const useWish = <T>(key: string) => useEngagementStore((s) => s.wishes[key] as T | undefined);
export const useMoodChoice = () =>
  useEngagementStore((s) => ("mood" in s.wishes ? (s.wishes.mood as MoodId | null) : (s.mood?.mine ?? null)));
export const useThemeWish = (cardId: string | undefined) =>
  useEngagementStore((s) => (cardId ? (s.wishes[`theme:${cardId}`] as ThemeId | undefined) : undefined));
