// The cards of a board, as this browser may know them.
//
// Every read goes through the database function board_cards(), or through
// board_cards_styled(), which adds how a card looks: while people write, the cards of
// others come without their text and their look, and the author is given for
// one's own and for revealed cards only. The table answers with the
// remaining columns, and realtime delivers rows of just those; what a row
// lacks is asked for with a read.

import type { Database } from "@/types/supabase";

export type CardRow = Database["public"]["Tables"]["retro_cards"]["Row"];
/** What says as much about a card as its text, and is hidden like it. */
export const LOOKS = ["theme", "effect", "sticker", "kind"] as const;
type Unsaid = "content" | "author_id" | "participant_id" | "same_mine" | (typeof LOOKS)[number];
/** A row as realtime delivers it: without its text, and with the author only when it may be known. */
export type FeedCard = Omit<CardRow, Unsaid> & Partial<Pick<CardRow, Unsaid>>;

/** The columns of the table itself that can be asked for. */
export const CARD_COLUMNS = "id, retro_id, column_name, group_id, author_revealed, created_at";

// The second one: undone a moment ago, and the API has not noticed yet.
const NO_SUCH_FUNCTION = ["PGRST202", "42883"];
const ASK_AGAIN_AFTER_MS = 60_000;
// With everything (086), with designs (077), and as before both.
const READERS = ["board_cards_styled", "board_cards_themed", "board_cards"] as const;
let reader = 0;
let askBestAt = 0;

/**
 * Reads cards with all that the database knows about how they look. Without a
 * migration they are read as before it, and for a while nothing else is tried.
 */
export async function readThemedCards<T extends { error: { code?: string } | null }>(
  ask: (name: "board_cards") => PromiseLike<T>,
): Promise<T> {
  if (Date.now() >= askBestAt) reader = 0;
  for (let i = reader; ; i++) {
    // The type of all three is the same.
    const answer = await ask(READERS[i] as "board_cards");
    if (i === READERS.length - 1 || !NO_SUCH_FUNCTION.includes(answer.error?.code ?? "")) {
      if (i > reader) {
        reader = i;
        askBestAt = Date.now() + ASK_AGAIN_AFTER_MS;
      }
      return answer;
    }
  }
}

const OPEN_PHASES = ["group", "vote", "discuss", "summary"];
/** Whether everybody reads the texts in this phase. A phase not known here: no. */
export const textsAreOpen = (phase: string | null | undefined) => !!phase && OPEN_PHASES.includes(phase);

/**
 * While the texts are not open, only one's own stay in the page, and so do the
 * designs, which say as much as a text: also when the retro goes back to writing, and when an answer from before that arrives late.
 * Returns the same list when there is nothing to take out.
 */
export function withoutClosedTexts(cards: CardRow[], phase: string | null | undefined, viewer: string | null) {
  if (!viewer || !phase || textsAreOpen(phase)) return cards;
  const closed = (c: CardRow) => (!!c.content || LOOKS.some((k) => !!c[k])) && c.author_id !== viewer;
  const close = (c: CardRow) => {
    const rest: CardRow = { ...c, content: "" };
    LOOKS.forEach((k) => { if (rest[k]) rest[k] = null; });
    return rest;
  };
  return cards.some(closed) ? cards.map((c) => (closed(c) ? close(c) : c)) : cards;
}

const COUNTED_PHASES = ["discuss", "summary"];
/** Whether everybody reads all votes in this phase. A phase not known here: no. */
export const votesAreCounted = (phase: string | null | undefined) => !!phase && COUNTED_PHASES.includes(phase);

/**
 * Until voting has ended, only one's own votes stay in the page. The database gives out
 * no others (087); this is for the way back from the discussion, late answers, and a
 * database from before that. `own`: the viewer's entries as a participant.
 */
export function withoutSecretVotes<V extends { participant_id: string | null }>(votes: V[], phase: string | null | undefined, own: (id: string) => boolean) {
  if (!phase || votesAreCounted(phase)) return votes;
  const mine = (v: V) => !!v.participant_id && own(v.participant_id);
  return votes.every(mine) ? votes : votes.filter(mine);
}

/**
 * Whether a delivered change is one of the text, which the row does not contain:
 * nothing it does contain has changed.
 */
export function textChanged(row: FeedCard, old: Partial<FeedCard> | undefined) {
  if ("content" in row) return false;
  if ((["same_here", "same_rev", "shown_author"] as const).some((k) => old?.[k] !== row[k])) return false;
  return (["group_id", "column_name", "author_revealed"] as const).every((k) => !!old && k in old && old[k] === row[k]);
}

/** A delivered row, with the author only if it is the viewer or revealed. */
export function feedCard(row: FeedCard, viewer: string | undefined): FeedCard {
  const { author_id, participant_id, ...rest } = row;
  LOOKS.forEach((k) => delete rest[k]); // never delivered, so not taken from here either
  delete rest.same_mine;
  const known = !!author_id && (author_id === viewer || row.author_revealed);
  return known ? { ...rest, author_id, participant_id } : rest;
}

/**
 * What the others are told about a new card before it is saved: where it goes,
 * nothing about what it says or who writes it.
 */
export const announced = ({ id, retro_id, column_name }: CardRow) => ({ id, retro_id, column_name, content: "" });

/** The placeholder for such a card. Older tabs announce more; it is left out. */
export function placeholderFor(card: Partial<CardRow>, retroId: string): CardRow | null {
  if (typeof card?.id !== "string" || typeof card.column_name !== "string") return null;
  return {
    id: card.id,
    retro_id: retroId,
    column_name: card.column_name,
    content: "",
    author_id: null,
    participant_id: null,
    group_id: null,
    author_revealed: false,
    created_at: new Date().toISOString(),
  };
}
