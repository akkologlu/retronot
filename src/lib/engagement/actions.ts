// What one can do: answer, choose, react. The database says whether it counts;
// until then the choice is shown as a wish (store.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { toast } from "sonner";
import { useRetroStore } from "@/lib/store/retro-store";
import {
  MAX_REACTIONS_PER_CARD,
  type CardReactionId,
  type LiveReactionId,
  type MoodId,
  type Poll,
  type ThemeId,
  type WordId,
  WORDS,
} from "./catalog";
import { liveReactionsOn } from "./flags";
import { createLatestWins, type Outcome } from "./latest-wins";
import { createAllowance, liveEffects } from "./live-effects";
import { NO_REACTIONS, setWish, useEngagementStore, withWishes } from "./store";
import { applyCardReactions, applyMood, applyPolls, applyWord, listeners, sentNow, tellOthers } from "./sync";

type Client = SupabaseClient<Database>;
type ActionItem = Database["public"]["Tables"]["action_items"]["Row"];

const NOT_SAVED = "Couldn't save your choice. Check your connection and try again.";
const lanes = createLatestWins();

const refusal = (outcome: Outcome) =>
  "error" in outcome && outcome.error.hint ? outcome.error.message : NOT_SAVED;

// An answer for a page that shows another retro by now is for nobody.
const stillHere = (retroId: string | undefined) => !!retroId && useRetroStore.getState().retro?.id === retroId;

export function chooseMood(supabase: Client, retroId: string, mood: MoodId | null) {
  let sentAt: number;
  setWish("mood", mood);
  lanes.send(
    `mood:${retroId}`,
    () => {
      sentAt = sentNow();
      return supabase.rpc("set_retro_mood", { p_retro_id: retroId, p_mood: mood });
    },
    (outcome, newer) => {
      if (!stillHere(retroId)) return;
      const saved = "data" in outcome ? applyMood(outcome.data, sentAt) : null;
      if (saved) tellOthers({ kind: "mood" });
      if (newer) return;
      setWish("mood", undefined);
      if (!saved) toast.error(refusal(outcome));
    },
  );
}

export function answerPoll(supabase: Client, pollId: string, choice: number) {
  const retroId = useRetroStore.getState().retro?.id;
  let sentAt: number;
  setWish(`poll:${pollId}`, choice);
  lanes.send(
    `poll:${pollId}`,
    () => {
      sentAt = sentNow();
      return supabase.rpc("answer_poll", { p_poll_id: pollId, p_choice: choice });
    },
    (outcome, newer) => {
      if (!stillHere(retroId)) return;
      const polls = "data" in outcome ? applyPolls(outcome.data, sentAt) : null;
      if (polls) tellOthers({ kind: "answers" });
      if (newer) return;
      setWish(`poll:${pollId}`, undefined);
      if (!polls) toast.error(refusal(outcome));
    },
  );
}

type Managed = { polls: Poll[] } | { problem: string };

/** The id is chosen here: repeating the request after a lost answer does not start a second poll. */
export async function startPoll(supabase: Client, retroId: string, id: string, question: string, options: string[]) {
  return manage(retroId, `start:${id}`, () =>
    supabase.rpc("start_poll", { p_retro_id: retroId, p_poll_id: id, p_question: question, p_options: options }));
}
export async function closePoll(supabase: Client, retroId: string, id: string) {
  return manage(retroId, `close:${id}`, () => supabase.rpc("close_poll", { p_poll_id: id }));
}
function manage(retroId: string, key: string, send: Parameters<typeof lanes.send>[1]) {
  return new Promise<Managed>((resolve) =>
    lanes.send(key, send, (outcome) => {
      const polls = "data" in outcome && stillHere(retroId) ? applyPolls(outcome.data) : null;
      if (polls) tellOthers({ kind: "polls" });
      resolve(polls ? { polls } : { problem: refusal(outcome) });
    }),
  );
}

/** Returns false if there were too many already. */
export function reactToCard(supabase: Client, cardId: string, reaction: CardReactionId, on: boolean) {
  const retroId = useRetroStore.getState().retro?.id;
  const { reactions, wishes } = useEngagementStore.getState();
  const shown = withWishes(cardId, reactions?.[cardId] ?? NO_REACTIONS, wishes);
  if (on && !shown.mine.includes(reaction) && shown.mine.length >= MAX_REACTIONS_PER_CARD) {
    toast.info(`You can use up to ${MAX_REACTIONS_PER_CARD} different reactions on a card.`);
    return false;
  }
  const key = `react:${cardId}:${reaction}`;
  let sentAt: number;
  setWish(key, on);
  lanes.send(
    key,
    () => {
      sentAt = sentNow();
      return supabase.rpc("set_card_reaction", { p_card_id: cardId, p_reaction: reaction, p_on: on });
    },
    (outcome, newer) => {
      if (!stillHere(retroId)) return;
      const saved = "data" in outcome && applyCardReactions(outcome.data, sentAt);
      if (saved) tellOthers({ kind: "card", card_id: cardId });
      if (newer) return;
      setWish(key, undefined);
      if (!saved) toast.error(refusal(outcome));
    },
  );
  return true;
}

export function chooseTheme(supabase: Client, cardId: string, theme: ThemeId) {
  const retroId = useRetroStore.getState().retro?.id;
  const key = `theme:${cardId}`;
  setWish(key, theme);
  lanes.send(
    key,
    () => supabase.rpc("set_card_theme", { p_card_id: cardId, p_theme: theme }),
    (outcome, newer) => {
      if (!stillHere(retroId)) return;
      const saved = "data" in outcome;
      const { cards, applyServerCard } = useRetroStore.getState();
      const card = cards.find((c) => c.id === cardId);
      // Like a delivered row: a read that began earlier does not undo it.
      if (saved && card) applyServerCard({ ...card, theme });
      if (newer) return;
      setWish(key, undefined);
      if (!saved) toast.error(refusal(outcome));
    },
  );
}

/** For what the server tells the others afterwards, several people together. */
async function post(path: string, body: object) {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => null);
  const { status } = response;
  return response.ok ? { data: answer, error: null, status } : { data: null, error: answer ?? { message: "" }, status };
}

/**
 * One word for the sprint, once. Without an answer nobody knows whether it was saved: then it
 * stays the only one that can be sent, until an answer or a read says what counts.
 */
export function chooseWord(retroId: string, word: WordId) {
  setWish("word", word);
  setWish("word:unsure", undefined);
  lanes.send(
    `word:${retroId}`,
    () => post(`/api/retro/${retroId}/word`, { word }),
    (outcome) => {
      if (!stillHere(retroId)) return;
      if ("error" in outcome) {
        setWish("word", undefined);
        toast.error(refusal(outcome));
        return;
      }
      const mine = "data" in outcome && applyWord(outcome.data);
      if (!mine) setWish("word:unsure", true);
      else if (mine !== word) toast.info(`You had already chosen "${WORDS[mine as WordId]}". The first choice counts.`);
    },
  );
}

type Total = { card_id: string; total: number; mine: boolean; rev: number };
const isTotal = (x: unknown): x is Total => {
  const { card_id, total, mine, rev } = (x ?? {}) as Record<string, unknown>;
  return typeof card_id === "string" && typeof total === "number" && typeof mine === "boolean" && typeof rev === "number";
};

/** "Same here!": says how it should be. The total comes with the answer; the others get it with the card. */
export function saySame(cardId: string, on: boolean) {
  const retroId = useRetroStore.getState().retro?.id;
  if (!retroId) return;
  const key = `same:${cardId}`;
  setWish(key, on);
  lanes.send(
    key,
    () => post(`/api/retro/${retroId}/same`, { card_id: cardId, on }),
    (outcome, newer) => {
      if (!stillHere(retroId)) return;
      const saved = "data" in outcome && isTotal(outcome.data) ? outcome.data : null;
      const { cards, applyServerCard } = useRetroStore.getState();
      const card = cards.find((c) => c.id === cardId);
      // An answer that is older than the total on screen changes only one's own part.
      if (saved && card)
        applyServerCard({ ...card, same_mine: saved.mine, same_here: saved.total, same_rev: saved.rev });
      if (newer) return;
      setWish(key, undefined);
      if (!saved && card) toast.error(refusal(outcome));
    },
  );
}

/** One's own name on a card that is being discussed, until the discussion ends. Resolves to what went wrong. */
export function revealMyself(supabase: Client, cardId: string, visit: string) {
  const retroId = useRetroStore.getState().retro?.id;
  return new Promise<string | null>((resolve) =>
    lanes.send(
      `name:${cardId}`,
      () => supabase.rpc("reveal_myself", { p_card_id: cardId, p_visit: visit }),
      (outcome) => {
        const author = "data" in outcome && typeof outcome.data === "string" ? outcome.data : null;
        const { cards, applyServerCard } = useRetroStore.getState();
        const card = stillHere(retroId) ? cards.find((c) => c.id === cardId) : undefined;
        if (author && card) applyServerCard({ ...card, shown_author: author });
        resolve(author ? null : refusal(outcome));
      },
    ),
  );
}

export type Volunteered = { status: "yours" } | { status: "taken"; name: string | null } | { status: "closed" } | { status: "failed"; problem: string };

/** Takes an action that nobody has. Of two at the same moment the database lets one win. */
export function volunteer(supabase: Client, itemId: string) {
  const retroId = useRetroStore.getState().retro?.id;
  return new Promise<Volunteered>((resolve) =>
    lanes.send(
      `take:${itemId}`,
      () => supabase.rpc("volunteer_for_action", { p_item_id: itemId }),
      (outcome) => {
        if (!("data" in outcome)) return resolve({ status: "failed", problem: refusal(outcome) });
        const { status, name, item } = (outcome.data ?? {}) as { status?: string; name?: string | null; item?: ActionItem };
        const { actionItems, updateActionItem } = useRetroStore.getState();
        if (stillHere(retroId) && item?.id === itemId && actionItems.some((i) => i.id === itemId)) updateActionItem(item);
        if (status === "yours" || status === "closed") resolve({ status });
        else resolve({ status: "taken", name: name ?? null });
      },
    ),
  );
}

const allowed = createAllowance(listeners);
/** Shown here at once, and only by this call: the channel does not send it back. */
export function reactLive(reaction: LiveReactionId) {
  if (!liveReactionsOn() || !allowed()) return false;
  liveEffects.show(reaction, true);
  tellOthers({ kind: "live", reactions: [reaction] });
  return true;
}
