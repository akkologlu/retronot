// The topics of a retro and their order: the same on every page, and the same as in the
// database, which chooses the first topic of the discussion (first_topic(), 087).

import type { Database } from "@/types/supabase";

type Card = Database["public"]["Tables"]["retro_cards"]["Row"];
type Group = Database["public"]["Tables"]["retro_groups"]["Row"];
type Vote = Pick<Database["public"]["Tables"]["retro_votes"]["Row"], "card_id" | "participant_id">;

export interface Topic {
  /** Of the group, or of the card that is a topic of its own. */
  id: string;
  /** What stands for it in the database: its oldest card, which gets the votes too. */
  cardId: string;
  group: Group | null;
  cards: Card[];
  votes: number;
}

type Aged = { created_at: string; id: string };
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// The strings settle what is smaller than a millisecond.
const byAge = (a: Aged, b: Aged) =>
  Date.parse(a.created_at) - Date.parse(b.created_at) || byText(a.created_at, b.created_at) || byText(a.id, b.id);

/** In an order that says nothing about votes: groups first, then cards, the oldest first. */
export function topicsOf(cards: Card[], groups: Group[], votes: Vote[]): Topic[] {
  const perCard = new Map<string, number>();
  votes.forEach((v) => { if (v.card_id) perCard.set(v.card_id, (perCard.get(v.card_id) ?? 0) + 1); });
  const inGroup = new Map<string, Card[]>(groups.map((g) => [g.id, []]));
  const single: Card[] = [];
  cards.forEach((c) => (inGroup.get(c.group_id ?? "") ?? single).push(c));
  const topic = (of: Aged, group: Group | null, own: Card[]): Topic => ({
    id: of.id,
    cardId: own[0].id,
    group,
    cards: own,
    votes: own.reduce((sum, c) => sum + (perCard.get(c.id) ?? 0), 0),
  });
  return [
    ...groups.toSorted(byAge).flatMap((g) => {
      const own = inGroup.get(g.id)!;
      return own.length ? [topic(g, g, own.toSorted(byAge))] : [];
    }),
    ...single.toSorted(byAge).map((c) => topic(c, null, [c])),
  ];
}

/** Most votes first; what has the same number stays as it stood. */
export const ranked = (topics: Topic[]) => topics.toSorted((a, b) => b.votes - a.votes);
