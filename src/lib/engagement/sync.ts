// Keeps the playful parts of an open retro in step with the database.
//
// Whatever is saved is shown only as the database gives it: in the answer to
// one's own click, or in a read (playful_state(): check-in, polls, reactions and
// the smaller parts of the lobby and of writing, in one request). Reads happen on joining, on coming back to the page, at most
// once in SETTLED_MS with the reconciliation that runs anyway, and when somebody
// says over the retro's private channel that something changed.
// Whoever is in the retro can send anything there. So such a message has no
// numbers, and nothing in it is shown: it only makes this page read, for the
// cards it names, not more often than gapMs() allows. Live reactions are the
// exception: they are not saved anywhere, and are nothing but a message.

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { textsAreOpen } from "@/lib/board-cards";
import { usePresenceStore } from "@/lib/store/presence-store";
import { useRetroStore } from "@/lib/store/retro-store";
import {
  BuildSchema,
  LIFT_OFF,
  isAnimated,
  isCardReaction,
  isLiveReaction,
  MoodSchema,
  PollsSchema,
  reactionCounts,
  RecapSchema,
  WordSchema,
  wordTotals,
  type CardReactionId,
  type LiveReactionId,
  type Mood,
  type Poll,
} from "./catalog";
import { liveReactionsOn } from "./flags";
import { liveEffects } from "./live-effects";
import { NOT_OFFERED } from "./offered";
import { createOutbox, MAX_LIVE_TOGETHER, MAX_TOGETHER } from "./outbox";
import { playfulPrefs } from "./prefs";
import { playArrival } from "./arrivals";
import { emptyEngagement, setWish, useEngagementStore, type CardReactions } from "./store";

export const ENGAGEMENT_EVENT = "engagement";
/** Nothing was missed as far as anybody knows: a read this often is enough. */
export const SETTLED_MS = 60_000;
/** While realtime is down. */
export const DEGRADED_MS = 10_000;
/**
 * From a message to the read it asks for, at least. Whoever hears the message
 * says nothing about the same thing any more, so what they saved until then has to be
 * in the read, also if it reached them a little later.
 */
export const LISTEN_MS = 300;
/** Everybody hears a message at the same moment; the reads need not come at the same moment. */
const SPREAD_MS = 700;
/** How many answered is shown every now and then, not one by one. */
export const PROGRESS_MS = 1_500;
/** Everybody waits for a new poll. Not more often than this, whoever says so. */
export const URGENT_GAP_MS = 1_000;
/** More cards than this are not named: then all are read. */
export const MAX_CARDS_NAMED = 40;

/** Pause between two reads that messages ask for: all pages of a retro together read at most about five times a second. */
export const gapMs = (people: number) => Math.min(6_000, Math.max(2_000, people * 200));

/** What pages tell each other. Never who, what somebody answered, or a number. */
export type EngagementMessage =
  | { kind: "mood" }
  | { kind: "polls" }
  | { kind: "answers" }
  | { kind: "card"; card_id: string }
  | { kind: "live"; reactions: LiveReactionId[] };

/** Everybody who gets a message: who is online, or before that is known all participants. */
export function listeners() {
  const { presence, presentUserIds } = usePresenceStore.getState();
  return presence === "synced" ? presentUserIds.length : useRetroStore.getState().participants.length;
}

const outbox = createOutbox((messages) => {
  const channel: RealtimeChannel | null = useRetroStore.getState().realtimeChannel;
  // On a channel that is not joined, send() falls back to one HTTP request each.
  if (!channel || channel.state !== "joined") return false;
  void channel.send({ type: "broadcast", event: ENGAGEMENT_EVENT, payload: { messages } });
  // Whoever changed the same thing and hears this keeps quiet about it. So the one
  // who says it has to read as well: it does not hear itself.
  messages.forEach((m) => {
    if (m.kind === "card") askAgain?.("reactions", m.card_id);
    else if (m.kind !== "live") askAgain?.(m.kind === "mood" ? "mood" : "polls");
  });
  return true;
}, listeners);

/** Tells the others soon (outbox.ts). Without a joined channel nobody is told; their next read brings what was saved. */
export const tellOthers = outbox.add;

const set = useEngagementStore.setState;
const get = useEngagementStore.getState;

const PARTS = ["mood", "polls", "reactions", "words", "recap", "build"] as const;
type Part = (typeof PARTS)[number];
// The others change in one direction only, so an older answer cannot undo anything.
type Versioned = "mood" | "polls" | "reactions";
// Counts what was learned about each part. A read that began before the last of
// it is older, and is repeated.
const versions: Record<Versioned, number> = { mood: 0, polls: 0, reactions: 0 };
const cardTouchedAt = new Map<string, number>();
let readsDone = 0;
let askAgain: ((part: Part, cardId?: string) => void) | null = null;

/** Taken when a choice is sent. A read that ends before its answer comes may know more than the answer. */
export const sentNow = () => readsDone;
const overtaken = (sentAt: number | undefined, part: Part, cardId?: string) => {
  if (sentAt !== undefined && sentAt !== readsDone) askAgain?.(part, cardId);
};

export function applyMood(data: unknown, sentAt?: number): Mood | null {
  const mood = MoodSchema.safeParse(data);
  if (!mood.success) return null;
  versions.mood++;
  set(get().mood?.open && !mood.data.open ? { mood: mood.data, moodNews: true } : { mood: mood.data });
  overtaken(sentAt, "mood");
  return mood.data;
}

export function applyPolls(data: unknown, sentAt?: number): Poll[] | null {
  const polls = PollsSchema.safeParse(data);
  if (!polls.success) return null;
  versions.polls++;
  set({ polls: polls.data });
  overtaken(sentAt, "polls");
  return polls.data;
}

/** A word is chosen once, so whoever knows theirs keeps it. Returns it, or false if this is not an answer. */
export function applyWord(data: unknown): string | null | false {
  const word = WordSchema.safeParse(data);
  if (!word.success) return false;
  applyWordTotals((data as Record<string, unknown>).words);
  const mine = word.data.mine ?? get().words?.mine ?? null;
  set({ words: { open: word.data.open, mine } });
  if (mine) {
    setWish("word", undefined);
    setWish("word:unsure", undefined);
  }
  return mine;
}

/** They come with one's own answer and with the row of the retro; the higher number is the newer. */
export function applyWordTotals(value: unknown) {
  const totals = wordTotals(value);
  if (totals && totals.rev > (get().wordTotals?.rev ?? -1)) set({ wordTotals: totals });
}

/** The answer of the database to one's own click. An older one does not change the totals. */
export function applyCardReactions(data: unknown, sentAt?: number): boolean {
  const { card_id: id, rev, counts, mine } = (data ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || typeof rev !== "number") return false;
  const saved = { rev, counts: reactionCounts(counts), mine: reactionIds(mine) };
  const before = get().reactions?.[id];
  cardTouchedAt.set(id, ++versions.reactions);
  if (!before || before.rev <= rev) set({ reactions: { ...get().reactions, [id]: saved } });
  overtaken(sentAt, "reactions", id);
  return true;
}

const reactionIds = (list: unknown) => (Array.isArray(list) ? list.filter(isCardReaction) : []);

type Client = SupabaseClient<Database>;

export function createEngagementSync(supabase: Client, retroId: string) {
  let active = true;
  let offers: readonly string[] | null = null;
  let lastCheck = -Infinity;
  let wasJoined = false;

  const phase = () => {
    const { retro } = useRetroStore.getState();
    return retro?.id === retroId ? retro.phase : null;
  };

  // Reactions exist only once writing is over. False: there are none, also none from
  // before the retro went back to writing, so opening the texts needs no read.
  let someHidden: boolean | null = null;
  let recapRead = false;

  /** Whether there can be something new about it. */
  const matters: Record<Part, () => boolean> = {
    // The totals of a closed check-in never change.
    mood: () => phase() === "lobby" || !get().mood || get().mood!.open,
    polls: () => phase() !== "lobby" || !get().polls,
    reactions: () => textsAreOpen(phase()) || someHidden === null,
    // The totals come with the retro itself; one's own word can come from another window.
    words: () => phase() === "lobby" && !get().words?.mine,
    recap: () => phase() === "lobby" && !recapRead,
    build: () => phase() === "write",
  };

  // ---- reading: one request at a time, for everything that is wanted by then
  const wanted = new Set<Part>();
  const wantedCards = new Set<string>();
  let everyCard = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let due = Infinity;
  let latest = Infinity;
  let lastStart = -Infinity;
  let reading = false;
  let readNext = false;

  const plan = (after: number, gap: number) => {
    const now = Date.now();
    let when = Math.max(now + after, lastStart + gap);
    if (due === Infinity) latest = when + LISTEN_MS * 3;
    // The one that is planned takes this along, a moment later if it is too close.
    else when = Math.min(when, Math.max(due, Math.min(now + Math.min(after, LISTEN_MS), latest)));
    if (when === due) return;
    if (timer) clearTimeout(timer);
    due = when;
    timer = setTimeout(() => void read(), when - now);
  };
  const want = (part: Part, cardId?: string) => {
    wanted.add(part);
    if (part !== "reactions") return;
    if (cardId) wantedCards.add(cardId);
    if (!cardId || wantedCards.size > MAX_CARDS_NAMED) everyCard = true;
  };
  askAgain = (part, cardId) => {
    want(part, cardId);
    plan(LISTEN_MS, gapMs(listeners()));
  };

  const read = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    due = Infinity;
    if (reading) return void (readNext = true);
    const parts = PARTS.filter((p) => wanted.has(p) && matters[p]() && (!offers || offers.includes(p)));
    if (!active || !phase() || !parts.length) return;
    const cards = everyCard ? null : [...wantedCards];
    parts.forEach((p) => wanted.delete(p));
    if (parts.includes("reactions")) {
      wantedCards.clear();
      everyCard = false;
    }
    reading = true;
    lastStart = Date.now();
    const began = { ...versions };
    try {
      const { data, error } = await supabase.rpc("playful_state", {
        p_retro_id: retroId,
        p_parts: parts,
        ...(cards && parts.includes("reactions") ? { p_card_ids: cards } : {}),
      });
      if (!active) return;
      if (error) {
        if (NOT_OFFERED.includes(error.code)) offer([]);
        else lastCheck = -Infinity; // the next check tries again
        return;
      }
      readsDone++;
      const answer = (data ?? {}) as Record<string, unknown>;
      if (Array.isArray(answer.offers)) offer(answer.offers);
      if ("mood" in answer) {
        if (versions.mood !== began.mood) askAgain?.("mood");
        else applyMood(answer.mood);
      }
      if ("polls" in answer) {
        if (versions.polls !== began.polls) askAgain?.("polls");
        else applyPolls(answer.polls);
      }
      if ("reactions" in answer) applyReactions(answer.reactions, began.reactions, cards);
      if ("words" in answer) applyWord(answer.words);
      if ("recap" in answer) {
        recapRead = true;
        set({ recap: RecapSchema.safeParse(answer.recap).data ?? null });
      }
      if ("build" in answer) takeStep(answer.build);
    } catch {
      lastCheck = -Infinity;
    } finally {
      reading = false;
      if (readNext && active) plan(0, URGENT_GAP_MS);
      readNext = false;
    }
  };

  const offer = (parts: string[]) => {
    offers = parts;
    if (parts.join() !== get().offers?.join()) set({ offers: parts });
    if (!parts.includes("reactions") && get().reactionsOffered) set({ reactionsOffered: false });
  };

  /** `cards`: only these were asked for, because somebody said that they changed. */
  const applyReactions = (rows: unknown, began: number, cards: string[] | null) => {
    if (!textsAreOpen(phase())) {
      someHidden = !Array.isArray(rows);
      return;
    }
    if (!Array.isArray(rows)) return void askAgain?.("reactions"); // the texts opened meanwhile
    const current = get().reactions ?? {};
    const next: Record<string, CardReactions> = cards ? { ...current } : {};
    cards?.forEach((id) => { delete next[id]; });
    rows.forEach((row: { card_id?: unknown; counts?: unknown; mine?: unknown }) => {
      if (typeof row?.card_id === "string")
        next[row.card_id] = { rev: 0, counts: reactionCounts(row.counts), mine: reactionIds(row.mine) };
    });
    // The answer to one's own click came meanwhile. Which of the two is newer is not known.
    cardTouchedAt.forEach((at, id) => {
      if (at <= began || (cards && !cards.includes(id))) return;
      if (current[id]) next[id] = current[id];
      askAgain?.("reactions", id);
    });
    // Cards that did not change stay the same object, so they do not render again.
    Object.keys(next).forEach((id) => {
      if (!current[id] || current[id] === next[id]) return;
      if (same(current[id], next[id])) next[id] = current[id];
    });
    const ids = Object.keys(next);
    const unchanged = get().reactions && ids.length === Object.keys(current).length && ids.every((id) => next[id] === current[id]);
    if (unchanged) return;
    set({ reactions: next });
    if (cards && document.visibilityState !== "hidden") cards.forEach((id) => {
      (Object.keys(next[id]?.counts ?? {}) as CardReactionId[]).forEach((r) => {
        const own = `react:${id}:${r}` in get().wishes;
        if (isAnimated(r) && !own && next[id].counts[r]! > (current[id]?.counts[r] ?? 0)) playArrival(id, r);
      });
    });
  };

  const takeTotals = () => {
    const { retro } = useRetroStore.getState();
    if (retro?.id === retroId) applyWordTotals(retro.words);
  };
  takeTotals();

  const unsubscribe = useRetroStore.subscribe((state, prev) => {
    if (state.retro?.words !== prev.retro?.words) takeTotals();
    if (state.retro?.phase === prev.retro?.phase || state.retro?.id !== retroId) return;
    const before = prev.retro?.id === retroId ? prev.retro.phase : null;
    // Nothing about cards stays when the texts close again.
    if (!textsAreOpen(state.retro.phase)) {
      const { reactions } = get();
      if (reactions) {
        someHidden = Object.keys(reactions).length > 0;
        set({ reactions: null });
      }
    } else if (!get().reactions) {
      if (someHidden === false) set({ reactions: {} });
      else want("reactions");
    }
    if (!before) return;
    // Only what the move itself changes: the lobby closes the check-in, the end closes a poll.
    if (get().mood?.open !== false) {
      want("mood");
      // Along with it; not worth a request of its own.
      if (matters.build()) want("build");
    }
    if (state.retro.phase === "summary" && (!get().polls || get().polls!.some((p) => p.open))) want("polls");
    // Also what was said about cards before this page knew that they are open.
    if (wanted.size) plan(Math.random() * SPREAD_MS, 0);
  });

  /** Returns whether it said something about this retro that can be true. */
  const receiveOne = (message: Record<string, unknown>): boolean => {
    const read = (part: Part, after: number, cardId?: string) => {
      want(part, cardId);
      if (matters[part]() && document.visibilityState !== "hidden")
        plan(after + Math.random() * SPREAD_MS, after ? gapMs(listeners()) : URGENT_GAP_MS);
      return true;
    };
    switch (message.kind) {
      case "live":
        if (!liveReactionsOn() || !Array.isArray(message.reactions)) return false;
        if (document.visibilityState !== "hidden" && playfulPrefs().liveReactions)
          message.reactions.slice(0, MAX_LIVE_TOGETHER).filter(isLiveReaction).forEach((r) => liveEffects.show(r));
        return true;
      case "mood":
        return phase() === "lobby" && read("mood", PROGRESS_MS);
      case "answers":
        return phase() !== "lobby" && read("polls", PROGRESS_MS);
      case "polls":
        return phase() !== "lobby" && read("polls", 0);
      case "card": {
        const id = message.card_id;
        if (typeof id !== "string" || !useRetroStore.getState().cards.some((c) => c.id === id)) return false;
        return read("reactions", LISTEN_MS, id);
      }
      default:
        return false;
    }
  };

  const takeStep = (value: unknown) => {
    const step = BuildSchema.safeParse(value).data ?? null;
    // It never goes back during a visit. No step: the retro has moved on, or it has no rocket.
    if (step === null || step > (get().build ?? -1)) set({ build: step });
  };

  return {
    /**
     * Whether the regular read of the retro's row should bring the rocket's step along: only
     * where there is a rocket that is not finished. The first step comes with check().
     */
    wantsStep: () => {
      const { build } = get();
      return active && phase() === "write" && build !== null && build < LIFT_OFF;
    },
    takeStep: (value: unknown) => { if (active && phase() === "write") takeStep(value); },
    /** Along with a reconciliation. `missed`: something may have been missed. */
    check(missed: boolean, joined: boolean) {
      // The connection has just gone: nothing is missed yet, and once it is back everything is read.
      if (wasJoined && !joined) lastCheck = Date.now();
      wasJoined = joined;
      if (!(missed && joined) && Date.now() - lastCheck < (joined ? SETTLED_MS : DEGRADED_MS)) return;
      lastCheck = Date.now();
      PARTS.filter((p) => matters[p]()).forEach((p) => want(p));
      void read();
    },
    /** Messages of somebody in the retro. */
    receive(payload: unknown) {
      const { messages } = (payload ?? {}) as Record<string, unknown>;
      if (!Array.isArray(messages)) return;
      const some = messages.slice(0, MAX_TOGETHER);
      outbox.heard(some.filter((m): m is EngagementMessage => !!m && receiveOne(m)));
    },
    stop() {
      active = false;
      askAgain = null;
      unsubscribe();
      if (timer) clearTimeout(timer);
      outbox.clear();
      cardTouchedAt.clear();
      set(emptyEngagement, true);
    },
  };
}
export type EngagementSync = ReturnType<typeof createEngagementSync>;

function same(a: CardReactions, b: CardReactions) {
  const ids = Object.keys(a.counts) as CardReactionId[];
  return (
    ids.length === Object.keys(b.counts).length &&
    ids.every((id) => a.counts[id] === b.counts[id]) &&
    a.mine.length === b.mine.length &&
    a.mine.every((id) => b.mine.includes(id))
  );
}
