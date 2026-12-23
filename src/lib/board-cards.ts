// The cards of a board, as this browser may know them.
//
// Every read goes through the database function board_cards(): while people
// write, the cards of others come without their text, and the author is given
// for one's own and for revealed cards only. The table answers with the
// remaining columns, and realtime delivers rows of just those; what a row
// lacks is asked for with a read.

import type { Database } from "@/types/supabase";

export type CardRow = Database["public"]["Tables"]["retro_cards"]["Row"];
type Unsaid = "content" | "author_id" | "participant_id";
/** A row as realtime delivers it: without its text, and with the author only when it may be known. */
export type FeedCard = Omit<CardRow, Unsaid> & Partial<Pick<CardRow, Unsaid>>;

/** The columns of the table itself that can be asked for. */
export const CARD_COLUMNS = "id, retro_id, column_name, group_id, author_revealed, created_at";

const OPEN_PHASES = ["group", "vote", "discuss", "summary"];
/** Whether everybody reads the texts in this phase. A phase not known here: no. */
export const textsAreOpen = (phase: string | null | undefined) => !!phase && OPEN_PHASES.includes(phase);

/**
 * While the texts are not open, only one's own stay in the page: also when the
 * retro goes back to writing, and when an answer from before that arrives late.
 * Returns the same list when there is nothing to take out.
 */
export function withoutClosedTexts(cards: CardRow[], phase: string | null | undefined, viewer: string | null) {
  if (!viewer || !phase || textsAreOpen(phase)) return cards;
  const closed = (c: CardRow) => !!c.content && c.author_id !== viewer;
  return cards.some(closed) ? cards.map((c) => (closed(c) ? { ...c, content: "" } : c)) : cards;
}

/**
 * Whether a delivered change is one of the text, which the row does not contain:
 * nothing it does contain has changed.
 */
export function textChanged(row: FeedCard, old: Partial<FeedCard> | undefined) {
  if ("content" in row) return false;
  return (["group_id", "column_name", "author_revealed"] as const).every((k) => !!old && k in old && old[k] === row[k]);
}

/** A delivered row, with the author only if it is the viewer or revealed. */
export function feedCard(row: FeedCard, viewer: string | undefined): FeedCard {
  const { author_id, participant_id, ...rest } = row;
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
    retro_id: card.retro_id ?? retroId,
    column_name: card.column_name,
    content: "",
    author_id: null,
    participant_id: null,
    group_id: null,
    author_revealed: false,
    created_at: new Date().toISOString(),
  };
}
