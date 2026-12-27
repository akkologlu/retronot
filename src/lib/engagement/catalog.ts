// What people can choose in the playful parts of a retro. The database accepts
// exactly these names (migrations 076-079); whatever else arrives is ignored.

import { z } from "zod";

// ---------------------------------------------------------------- mood check-in

export const MOODS = {
  amazing: "Amazing",
  happy: "Happy",
  good: "Good",
  neutral: "Neutral",
  tired: "Tired",
  frustrated: "Frustrated",
  overwhelmed: "Overwhelmed",
  sad: "Sad",
} as const;
export type MoodId = keyof typeof MOODS;
export const MOOD_IDS = Object.keys(MOODS) as MoodId[];
/** For bars and backgrounds. In this order neighbours differ for colour-blind eyes too, on white and on black. */
export const MOOD_COLOURS: Record<MoodId, string> = {
  amazing: "#c08400",
  happy: "#d4508f",
  good: "#2f8f3f",
  neutral: "#8290a3",
  tired: "#7d55d6",
  frustrated: "#c9452a",
  overwhelmed: "#0f9c98",
  sad: "#2f62d9",
};

// ---------------------------------------------------------------- card moods

export const THEMES = {
  classic: "Classic",
  on_fire: "On Fire",
  heartbroken: "Heartbroken",
  celebration: "Celebration",
  finally: "Finally",
  frustrated: "Frustrated",
  im_dead: "I'm Dead",
  love_it: "Love It",
} as const;
export type ThemeId = keyof typeof THEMES;
export const THEME_IDS = Object.keys(THEMES) as ThemeId[];
export const isTheme = (value: unknown): value is ThemeId => typeof value === "string" && Object.hasOwn(THEMES, value);
/** A design that is missing, hidden or not known here looks like every card always has. */
export const themeOf = (value: unknown): ThemeId => (isTheme(value) ? value : "classic");

// ---------------------------------------------------------------- text effects, stickers, kinds (086)

export const EFFECTS = { none: "None", pulse: "Pulse", wave: "Wave", wobble: "Wobble", emphasis: "Emphasis" } as const;
export type EffectId = keyof typeof EFFECTS;
export const EFFECT_IDS = Object.keys(EFFECTS) as EffectId[];

export const STICKERS = {
  none: "No sticker",
  flame: "Flame",
  bandage: "Bandage",
  crown: "Tiny crown",
  rain_cloud: "Rain cloud",
  spark: "Spark",
  coffee: "Coffee",
  melting: "Melting face",
} as const;
export type StickerId = keyof typeof STICKERS;
export const STICKER_IDS = Object.keys(STICKERS) as StickerId[];

export const KINDS = { normal: "Normal card", unpopular: "Unpopular opinion" } as const;
export type KindId = keyof typeof KINDS;

const oneOf = <T extends object>(all: T, value: unknown, otherwise: keyof T) =>
  typeof value === "string" && Object.hasOwn(all, value) ? (value as keyof T) : otherwise;
export const effectOf = (value: unknown): EffectId => oneOf(EFFECTS, value, "none");
export const stickerOf = (value: unknown): StickerId => oneOf(STICKERS, value, "none");
export const kindOf = (value: unknown): KindId => oneOf(KINDS, value, "normal");

/** How a card looks and what kind it is. Everything unknown is what cards have always been. */
export type Look = { theme: ThemeId; effect: EffectId; sticker: StickerId; kind: KindId };
export const PLAIN: Look = { theme: "classic", effect: "none", sticker: "none", kind: "normal" };
export type AnyLook = { [K in keyof Look]?: string | null };
export const lookOf = (from: AnyLook | null | undefined): Look => ({
  theme: themeOf(from?.theme),
  effect: effectOf(from?.effect),
  sticker: stickerOf(from?.sticker),
  kind: kindOf(from?.kind),
});
export const LOOK_KEYS = Object.keys(PLAIN) as (keyof Look)[];
export const sameLook = (a: Look, b: Look) => LOOK_KEYS.every((k) => a[k] === b[k]);

// ---------------------------------------------------------------- live reactions

export const LIVE_REACTIONS = {
  thumbs_up: { emoji: "👍", label: "Thumbs up" },
  heart: { emoji: "❤️", label: "Love" },
  joy: { emoji: "😂", label: "Laughing" },
  party: { emoji: "🎉", label: "Celebrate" },
  fire: { emoji: "🔥", label: "Fire" },
  clap: { emoji: "👏", label: "Applause" },
  wow: { emoji: "😮", label: "Wow" },
  sad: { emoji: "😢", label: "Sad" },
  rocket: { emoji: "🚀", label: "Rocket" },
  hundred: { emoji: "💯", label: "Hundred" },
} as const;
export type LiveReactionId = keyof typeof LIVE_REACTIONS;
export const LIVE_REACTION_IDS = Object.keys(LIVE_REACTIONS) as LiveReactionId[];
export const isLiveReaction = (value: unknown): value is LiveReactionId =>
  typeof value === "string" && Object.hasOwn(LIVE_REACTIONS, value);

// ---------------------------------------------------------------- card reactions

export const EMOJI_REACTIONS = {
  thumbs_up: { emoji: "👍", label: "Thumbs up" },
  heart: { emoji: "❤️", label: "Love" },
  joy: { emoji: "😂", label: "Laughing" },
  wow: { emoji: "😮", label: "Wow" },
  sad: { emoji: "😢", label: "Sad" },
  fire: { emoji: "🔥", label: "Fire" },
  clap: { emoji: "👏", label: "Clapping" },
  rocket: { emoji: "🚀", label: "Rocket" },
  hundred: { emoji: "💯", label: "Hundred" },
  raised_hands: { emoji: "🙌", label: "Raised hands" },
} as const;
export const ANIMATED_REACTIONS = {
  applause: "Applause",
  mind_blown: "Mind blown",
  facepalm: "Facepalm",
  this_is_fine: "This is fine",
  celebration: "Celebration",
  happy_dance: "Happy dance",
  crying: "Crying",
  shocked: "Shocked",
  slow_clap: "Slow clap",
  coffee_needed: "Coffee needed",
  legendary: "Legendary",
  mission_accomplished: "Mission accomplished",
} as const;
export type EmojiReactionId = keyof typeof EMOJI_REACTIONS;
export type AnimatedReactionId = keyof typeof ANIMATED_REACTIONS;
export type CardReactionId = EmojiReactionId | AnimatedReactionId;
export const EMOJI_REACTION_IDS = Object.keys(EMOJI_REACTIONS) as EmojiReactionId[];
export const ANIMATED_REACTION_IDS = Object.keys(ANIMATED_REACTIONS) as AnimatedReactionId[];
export const CARD_REACTION_IDS: CardReactionId[] = [...EMOJI_REACTION_IDS, ...ANIMATED_REACTION_IDS];
export const isAnimated = (id: CardReactionId): id is AnimatedReactionId => Object.hasOwn(ANIMATED_REACTIONS, id);
export const isCardReaction = (value: unknown): value is CardReactionId =>
  typeof value === "string" && (CARD_REACTION_IDS as string[]).includes(value);
export const reactionLabel = (id: CardReactionId) => (isAnimated(id) ? ANIMATED_REACTIONS[id] : EMOJI_REACTIONS[id].label);
/** Different reactions of one person on one card. The database has the last word. */
export const MAX_REACTIONS_PER_CARD = 5;

// ---------------------------------------------------------------- quick polls

export const POLL_QUESTION_MAX = 200;
export const POLL_OPTION_MAX = 80;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 6;
export const POLL_PRESETS = [
  { name: "Yes / No", question: "", options: ["Yes", "No"] },
  { name: "Agree / Neutral / Disagree", question: "", options: ["Agree", "Neutral", "Disagree"] },
  { name: "Ready to move on?", question: "Ready to move on?", options: ["Ready", "Almost", "Not yet"] },
  { name: "Need more time?", question: "Need more time?", options: ["Yes, a bit more", "No, I'm done"] },
  { name: "Confidence 1–5", question: "How confident are you in this?", options: ["1 – Not at all", "2", "3", "4", "5 – Very"] },
  { name: "Custom", question: "", options: ["", ""] },
] as const;

/** Totals are shown from this many answers on. Below it the database does not give them out. */
export const RESULTS_FROM = 3;
/** What the pages promise about single answers. No more: with few answers, or all the same, people can still guess. */
export const HIDDEN_ANSWERS = "Individual answers are hidden from other participants.";
export const ANSWERS_NOTE = `${HIDDEN_ANSWERS} Results are shown only when at least three people respond.`;

const MAX_COUNT = 1_000;

// ---------------------------------------------------------------- lobby

/** One word for the sprint. The database knows the same twelve (090). Labels may change, ids may not. */
export const WORDS = {
  calm: "Calm",
  chaotic: "Chaotic",
  productive: "Productive",
  blocked: "Blocked",
  fun: "Fun",
  exhausting: "Exhausting",
  smooth: "Smooth",
  surprising: "Surprising",
  focused: "Focused",
  confusing: "Confusing",
  rewarding: "Rewarding",
  intense: "Intense",
} as const;
export type WordId = keyof typeof WORDS;
export const WORD_IDS = Object.keys(WORDS) as WordId[];
export const isWord = (id: unknown): id is WordId => typeof id === "string" && Object.hasOwn(WORDS, id);

/** The steps of the rocket, from an empty launch pad to the lift-off. */
export const LIFT_OFF = 4;

// ---------------------------------------------------------------- answers of the database

const count = z.number().int().min(0);

export const WordSchema = z.object({
  open: z.boolean(),
  /** One's own word; nobody else's is ever given out. */
  mine: z.unknown().transform((m) => (isWord(m) ? m : null)),
});
export type OwnWord = z.infer<typeof WordSchema>;

export type WordTotals = { rev: number; counts: Partial<Record<WordId, number>> };
/** Null for anything that is not what the database writes. Unknown words are left out. */
export function wordTotals(value: unknown): WordTotals | null {
  const { rev, counts } = (value ?? {}) as Record<string, unknown>;
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || !counts || typeof counts !== "object") return null;
  const known: WordTotals["counts"] = {};
  WORD_IDS.forEach((id) => {
    const n = (counts as Record<string, unknown>)[id];
    if (typeof n === "number" && Number.isInteger(n) && n > 0) known[id] = Math.min(n, MAX_COUNT);
  });
  return { rev, counts: known };
}

const line = z.string().trim().min(1);
/** What the team did last time: nothing in it is made up, and what there is none of is missing. */
export const RecapSchema = z.object({
  topics: z.array(line).min(1).max(2).optional(),
  done: line.optional(),
  open: z.object({ text: line, carried: z.boolean() }).optional(),
}).refine((r) => r.topics || r.done || r.open);
export type Recap = z.infer<typeof RecapSchema>;
export const BuildSchema = z.number().int().min(0).max(LIFT_OFF).nullable();

export const MoodSchema = z.object({
  /** Whether answers are still taken. */
  open: z.boolean(),
  /** One's own answer; nobody else's is ever given out. */
  mine: z.string().nullable().transform((m) => (m && Object.hasOwn(MOODS, m) ? (m as MoodId) : null)),
  answered: count,
  /** Only when the lobby has closed, and only from RESULTS_FROM answers on. */
  counts: z.record(z.string(), count).nullable(),
});
export type Mood = z.infer<typeof MoodSchema>;

export const PollSchema = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(z.string()),
  open: z.boolean(),
  answered: count,
  /** One's own choice, counted from 1, while the poll is open. */
  mine: count.nullable(),
  /** Only of a closed poll with at least RESULTS_FROM answers. */
  counts: z.array(count).nullable(),
});
export type Poll = z.infer<typeof PollSchema>;
export const PollsSchema = z.array(PollSchema);

/** The totals of a card, without anything that is not a known reaction with a sensible number. */
export function reactionCounts(value: unknown): Partial<Record<CardReactionId, number>> {
  const counts: Partial<Record<CardReactionId, number>> = {};
  if (!value || typeof value !== "object") return counts;
  CARD_REACTION_IDS.forEach((id) => {
    const n = (value as Record<string, unknown>)[id];
    if (typeof n === "number" && Number.isInteger(n) && n > 0) counts[id] = Math.min(n, MAX_COUNT);
  });
  return counts;
}
