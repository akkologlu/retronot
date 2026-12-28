import { create } from "zustand";
import { Database } from "@/types/supabase";
import type { RealtimeChannel } from "@supabase/supabase-js";
import * as sync from "@/lib/store/card-sync";
import type {
  CardLook,
  CardMutationToken,
  CardSnapshotChanges,
  CardSyncState,
  CardSyncView,
  MutationOutcome,
  SnapshotHandle,
} from "@/lib/store/card-sync";
import { BROADCAST_GRACE_MS } from "@/lib/store/card-sync";
import { votesAreCounted, withoutClosedTexts, withoutSecretVotes, type FeedCard } from "@/lib/board-cards";
import { sameData } from "@/lib/same-data";
import { startedEarlier, type Visit } from "@/lib/phase-visit";

type Retro = Database["public"]["Tables"]["retros"]["Row"];
type Participant = Database["public"]["Tables"]["retro_participants"]["Row"];
type Card = Database["public"]["Tables"]["retro_cards"]["Row"];
type Group = Database["public"]["Tables"]["retro_groups"]["Row"];
type Vote = Database["public"]["Tables"]["retro_votes"]["Row"];
type ActionItem = Database["public"]["Tables"]["action_items"]["Row"];

export interface ParticipantUser {
  fullName: string | null;
  avatarUrl: string | null;
}

// How long a local discussion card change wins over rows coming from the server.
// Polls and realtime echoes started before the change can still deliver the old card.
export const LOCAL_DISCUSSION_CARD_GUARD_MS = 3000;

/**
 * Who says so. A row: the database. A notice: a broadcast, or a request that got
 * no answer; reads that begin within the grace period may not know of it yet.
 * One's own: a request under way, which stands until it is answered.
 */
export type VoteSource = "row" | "notice" | "own";
const VOTE_HOLD_MS: Record<VoteSource, number> = { row: 0, notice: BROADCAST_GRACE_MS, own: Infinity };

/** A text of one's own that was not saved, or not sent before the phase ended. */
export interface UnsavedText {
  retroId: string;
  userId: string;
  column: string;
  content: string;
  /** How it was to look. */
  look?: CardLook;
}

/** The last phase move sent, until it is answered. Overdue: it was given up waiting for. */
export type PhaseRequest = { sentAt: number; overdue: boolean; ended: Promise<void> };

interface RetroState {
  retro: Retro | null;
  phaseRequest: PhaseRequest | null;
  setPhaseRequest: (request: PhaseRequest | null) => void;
  /** The visit a move was sent for, until its answer and the retro were seen. */
  unsettledVisit: Visit | null;
  setUnsettledVisit: (visit: Visit | null) => void;
  localDiscussionCard: { cardId: string | null; until: number } | null;
  participants: Participant[];
  cards: Card[];
  groups: Group[];
  votes: Vote[];
  actionItems: ActionItem[];
  participantUsers: Record<string, ParticipantUser>;

  /** Who is looking, as checked by the server. Set and cleared together with the retro. */
  userId: string | null;
  setUserId: (userId: string) => void;

  setRetro: (retro: Retro) => void;
  /**
   * Applies a row from realtime. A row of an earlier visit of a phase arrived
   * late: it is left out, and false returned. The caller then reads the retro,
   * because the start times come from servers whose clocks may differ.
   */
  applyServerRetro: (retro: Retro) => boolean;
  /** Version of the retro row at the start of a read (see applyRetroSnapshot). */
  beginRetroSnapshot: () => number;
  /**
   * Applies a polled retro row unless the row changed (realtime or local)
   * after the read began, whatever the direction of the change. Returns
   * whether it was applied.
   */
  applyRetroSnapshot: (retro: Retro, version: number) => boolean;
  setLocalDiscussionCard: (cardId: string | null) => void;
  setParticipants: (participants: Participant[]) => void;
  setParticipantUsers: (map: Record<string, ParticipantUser>) => void;
  setCards: (cards: Card[]) => void;
  setGroups: (groups: Group[]) => void;
  setVotes: (votes: Vote[]) => void;
  setActionItems: (items: ActionItem[]) => void;
  addActionItem: (item: ActionItem) => void;
  updateActionItem: (item: ActionItem) => void;
  removeActionItem: (id: string) => void;

  addParticipant: (participant: Participant) => void;
  removeParticipant: (id: string) => void;
  updateParticipant: (participant: Participant) => void;
  setParticipantOnline: (userId: string, online: boolean) => void;

  addCard: (card: Card) => void;
  updateCard: (card: Card) => void;
  removeCard: (id: string) => void;

  // Card synchronisation (see card-sync.ts). Metadata is scoped to one retro
  // mount: beginCardSync and reset start a new epoch.
  cardSync: CardSyncView;
  /** `viewer`: who is looking. While the texts are not open, only theirs are kept. */
  beginCardSync: (retroId: string, viewer?: string) => void;
  applyServerCard: (row: FeedCard) => void;
  applyServerCardDelete: (id: string) => void;
  applyBroadcastCard: (card: Card) => void;
  applyBroadcastCardReplace: (oldId: string, card: Card) => void;
  applyBroadcastCardDelete: (id: string) => void;
  beginCardSnapshot: () => SnapshotHandle;
  /** Applies a snapshot and tells which cards it added, removed or changed. */
  applyCardSnapshot: (
    rows: Card[],
    handle: SnapshotHandle & { complete: boolean },
  ) => CardSnapshotChanges;
  /** Applies single cards, as read by a request that began at `handle`. */
  applyCardRead: (rows: Card[], handle: SnapshotHandle) => void;
  beginCardCreate: (card: Card) => CardMutationToken;
  /** `saved`: the card ended up saved (answered, or its row was seen meanwhile). */
  settleCardCreate: (
    token: CardMutationToken,
    outcome: MutationOutcome,
    saved?: Card,
  ) => { live: boolean; saved: boolean };
  beginCardEdit: (id: string, content: string, look?: CardLook) => CardMutationToken | null;
  /** `rolledBack`: the failed edit was on screen and was undone. `saved`: the look the database has now. */
  settleCardEdit: (
    token: CardMutationToken,
    outcome: MutationOutcome,
    saved?: CardLook,
  ) => { live: boolean; rolledBack: boolean };
  beginCardDelete: (id: string) => CardMutationToken | null;
  settleCardDelete: (
    token: CardMutationToken,
    outcome: MutationOutcome,
  ) => boolean;

  addGroup: (group: Group) => void;
  updateGroup: (group: Group) => void;
  removeGroup: (id: string) => void;

  addVote: (vote: Vote, source?: VoteSource) => void;
  removeVote: (id: string, source?: VoteSource) => void;
  /** All votes of the retro, as read by a request that began at `startedAt`. */
  applyVoteSnapshot: (rows: Vote[], startedAt: number) => void;
  /**
   * Whether `votes` are all votes that were given. Not while others vote, and after that
   * only once a read that began after the end has brought them.
   */
  votesComplete: boolean;

  /** Texts to offer again as soon as cards can be written. */
  unsavedTexts: UnsavedText[];
  keepUnsavedTexts: (texts: UnsavedText[]) => void;
  /** Hands them over, once. */
  takeUnsavedTexts: (retroId: string, userId: string) => UnsavedText[];

  drafts: Record<string, { column: string; length: number }>;
  setDraft: (
    userId: string,
    draft: { column: string; length: number } | null,
  ) => void;
  setDrafts: (
    drafts: Record<string, { column: string; length: number }>,
  ) => void;

  realtimeChannel: RealtimeChannel | null;
  setRealtimeChannel: (channel: RealtimeChannel | null) => void;

  reset: () => void;
}

const initialState = {
  retro: null,
  userId: null,
  phaseRequest: null,
  unsettledVisit: null,
  localDiscussionCard: null,
  participants: [],
  cards: [],
  groups: [],
  votes: [],
  actionItems: [],
  participantUsers: {},
  drafts: {},
  realtimeChannel: null,
  unsavedTexts: [],
  votesComplete: false,
};

type CardSlice = { cards: Card[]; cardSync: CardSyncState };

function toView({ clock, lastSnapshotSeq, ...view }: CardSyncState): CardSyncView {
  void clock;
  void lastSnapshotSeq;
  return view;
}

const VIEW_KEYS = ["retroId", "epoch", "pending", "placeholders", "deleted", "touched"] as const;

// Returns `state` itself when nothing changed: Zustand then notifies nobody.
function replaceById<T extends { id: string }>(list: T[], item: T, merge = false): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return list;
  const next = merge ? { ...list[i], ...item } : item;
  if (sameData(list[i], next)) return list;
  const copy = list.slice();
  copy[i] = next;
  return copy;
}
const addById = <T extends { id: string }>(list: T[], item: T) =>
  list.some((x) => x.id === item.id) ? list : [...list, item];
const removeById = <T extends { id: string }>(list: T[], id: string) =>
  list.some((x) => x.id === id) ? list.filter((x) => x.id !== id) : list;

export const useRetroStore = create<RetroState>((setState, get) => {
  // Whatever brings cards, votes or another phase: texts that are not open and votes
  // that are still secret never stay. In the same step as the change, so that no screen
  // shows them in between.
  let viewer: string | null = null;
  /** When this page learned that voting had ended. A read from before that lacks votes. */
  let countedSince = Infinity;
  const knownVotes = (votes: Vote[], phase: string | undefined, people: Participant[]) =>
    viewer ? withoutSecretVotes(votes, phase, (id) => people.some((p) => p.id === id && p.user_id === viewer)) : votes;
  const set = (change: Partial<RetroState> | ((state: RetroState) => Partial<RetroState>)) =>
    setState((state) => {
      const next = typeof change === "function" ? change(state) : change;
      if (next === state || !(next.retro || next.cards || next.votes)) return next;
      const phase = (next.retro ?? state.retro)?.phase;
      const kept: Partial<RetroState> = {};
      const cards = next.cards ?? state.cards;
      const open = withoutClosedTexts(cards, phase, viewer);
      if (open !== cards) kept.cards = open;
      const votes = next.votes ?? state.votes;
      const known = knownVotes(votes, phase, next.participants ?? state.participants);
      if (known !== votes) kept.votes = known;
      if (!votesAreCounted(phase)) {
        countedSince = Infinity;
        if (state.votesComplete) kept.votesComplete = false;
      } else if (countedSince === Infinity) countedSince = Date.now();
      return Object.keys(kept).length ? { ...next, ...kept } : next;
    });
  // The card sync's ordering clock and last applied snapshot are bookkeeping
  // only: kept here, outside the observable state, so that starting or
  // applying an unchanged snapshot notifies no subscriber.
  let internals = { clock: 0, lastSnapshotSeq: 0 };
  const slice = (): CardSlice => {
    const { cards, cardSync } = get();
    return { cards, cardSync: { ...cardSync, ...internals } };
  };
  // Writes the card slice only when a rule changed something visible.
  const apply = (next: CardSlice) => {
    internals = { clock: next.cardSync.clock, lastSnapshotSeq: next.cardSync.lastSnapshotSeq };
    const current = get();
    const viewChanged = VIEW_KEYS.some((k) => next.cardSync[k] !== current.cardSync[k]);
    if (next.cards !== current.cards || viewChanged)
      set({ cards: next.cards, cardSync: viewChanged ? toView(next.cardSync) : current.cardSync });
  };
  // The last word on each vote, and until when it stands against reads that
  // began before then. Bookkeeping only, outside the observable state.
  const voteWord = new Map<string, { here: boolean; until: number }>();
  const setVoteWord = (id: string, here: boolean, source: VoteSource) =>
    voteWord.set(id, { here, until: Date.now() + VOTE_HOLD_MS[source] });
  // Bumped by every realtime or local change to the retro row: a poll that
  // read the row before a newer change must not overwrite it. Bookkeeping
  // only, so it lives outside the observable state like the card internals.
  // Reads are ordered as well: of two reads, an answer to the one that began
  // earlier does not replace what the later one brought.
  let retroClock = 0;
  let retroVersion = 0; // of the change or read now shown
  const mergeServerRetro = (state: RetroState, retro: Retro) => {
    const guard = state.localDiscussionCard;
    const active = !!guard && Date.now() < guard.until;
    const next = active ? { ...retro, current_discussion_card_id: guard!.cardId } : retro;
    const sameRetro = sameData(next, state.retro);
    if (sameRetro && (active || guard === null)) return state;
    return {
      retro: sameRetro ? state.retro : next,
      ...(active ? {} : { localDiscussionCard: null }),
    };
  };
  const freshSync = (retroId: string | null, epoch: number) => {
    internals = { clock: 0, lastSnapshotSeq: 0 };
    return toView(sync.emptyCardSync(retroId, epoch));
  };

  return {
  ...initialState,
  cardSync: freshSync(null, 0),

  setPhaseRequest: (phaseRequest) => set({ phaseRequest }),
  setUnsettledVisit: (unsettledVisit) => set({ unsettledVisit }),
  setRetro: (retro) => {
    retroVersion = ++retroClock;
    set({ retro });
  },
  applyServerRetro: (retro) => {
    const current = get().retro;
    // Not a newer change: a read that is under way stays valid.
    if (current?.id === retro.id && startedEarlier(retro.phase_started_at, current.phase_started_at))
      return false;
    retroVersion = ++retroClock;
    set((state) => mergeServerRetro(state, retro));
    return true;
  },
  beginRetroSnapshot: () => ++retroClock,
  applyRetroSnapshot: (retro, version) => {
    if (version < retroVersion) return false;
    retroVersion = version;
    set((state) => mergeServerRetro(state, retro));
    return true;
  },
  setLocalDiscussionCard: (cardId) => {
    retroVersion = ++retroClock;
    set((state) =>
      state.retro
        ? {
            retro: { ...state.retro, current_discussion_card_id: cardId },
            localDiscussionCard: {
              cardId,
              until: Date.now() + LOCAL_DISCUSSION_CARD_GUARD_MS,
            },
          }
        : {},
    );
  },
  setParticipants: (participants) => set({ participants }),
  setParticipantUsers: (participantUsers) => set({ participantUsers }),
  setCards: (cards) => set({ cards }),
  setGroups: (groups) => set({ groups }),
  // All of them, as the server had them for the phase it read them in.
  setVotes: (votes) => set((state) => ({ votes, votesComplete: votesAreCounted(state.retro?.phase) })),
  setActionItems: (actionItems) => set({ actionItems }),
  addActionItem: (item) =>
    set((state) => {
      const actionItems = addById(state.actionItems, item);
      return actionItems === state.actionItems ? state : { actionItems };
    }),
  updateActionItem: (item) =>
    set((state) => {
      const actionItems = replaceById(state.actionItems, item);
      return actionItems === state.actionItems ? state : { actionItems };
    }),
  removeActionItem: (id) =>
    set((state) => {
      const actionItems = removeById(state.actionItems, id);
      return actionItems === state.actionItems ? state : { actionItems };
    }),
  setRealtimeChannel: (realtimeChannel) =>
    set((state) => (state.realtimeChannel === realtimeChannel ? state : { realtimeChannel })),

  addParticipant: (participant) =>
    set((state) => {
      const participants = addById(state.participants, participant);
      return participants === state.participants ? state : { participants };
    }),
  removeParticipant: (id) =>
    set((state) => {
      const participants = removeById(state.participants, id);
      return participants === state.participants ? state : { participants };
    }),
  updateParticipant: (participant) =>
    set((state) => {
      const participants = replaceById(state.participants, participant, true);
      return participants === state.participants ? state : { participants };
    }),
  setParticipantOnline: (userId, online) =>
    set((state) => {
      if (!state.participants.some((p) => p.user_id === userId && p.online !== online))
        return state;
      return {
        participants: state.participants.map((p) =>
          p.user_id === userId && p.online !== online ? { ...p, online } : p,
        ),
      };
    }),

  addCard: (card) =>
    set((state) => {
      const cards = addById(state.cards, card);
      return cards === state.cards ? state : { cards };
    }),
  updateCard: (card) =>
    set((state) => {
      const cards = replaceById(state.cards, card);
      return cards === state.cards ? state : { cards };
    }),
  removeCard: (id) =>
    set((state) => {
      const cards = removeById(state.cards, id);
      return cards === state.cards ? state : { cards };
    }),

  beginCardSync: (retroId, forViewer) => {
    viewer = forViewer ?? null;
    set((state) => ({
      cards: state.cards,
      cardSync: freshSync(retroId, state.cardSync.epoch + 1),
    }));
  },
  applyServerCard: (row) => apply(sync.applyServerRow(slice(), row)),
  applyServerCardDelete: (id) =>
    apply(sync.applyServerDelete(slice(), id)),
  applyBroadcastCard: (card) =>
    apply(sync.applyBroadcastCard(slice(), card, Date.now())),
  applyBroadcastCardReplace: (oldId, card) =>
    apply(sync.applyBroadcastReplace(slice(), oldId, card, Date.now())),
  applyBroadcastCardDelete: (id) =>
    apply(sync.applyBroadcastDelete(slice(), id)),
  beginCardSnapshot: () => {
    const { state, handle } = sync.beginSnapshot(slice(), Date.now());
    apply(state);
    return handle;
  },
  applyCardSnapshot: (rows, handle) => {
    const before = slice();
    const after = sync.applySnapshot(before, rows, handle);
    apply(after);
    return sync.snapshotChanges(before, after);
  },
  applyCardRead: (rows, handle) =>
    apply(sync.applyCardRead(slice(), rows, handle.seq)),
  beginCardCreate: (card) => {
    const { state, token } = sync.beginCreate(slice(), card);
    apply(state);
    return token;
  },
  settleCardCreate: (token, outcome, saved) => {
    const result = sync.settleCreate(
      slice(),
      token,
      outcome,
      saved,
      Date.now(),
    );
    apply(result.state);
    return { live: result.live, saved: result.saved };
  },
  beginCardEdit: (id, content, look) => {
    const begun = sync.beginEdit(slice(), id, content, look);
    if (!begun) return null;
    apply(begun.state);
    return begun.token;
  },
  settleCardEdit: (token, outcome, saved) => {
    const { state, live, rolledBack } = sync.settleEdit(slice(), token, outcome, saved);
    apply(state);
    return { live, rolledBack };
  },
  beginCardDelete: (id) => {
    const begun = sync.beginDelete(slice(), id);
    if (!begun) return null;
    apply(begun.state);
    return begun.token;
  },
  settleCardDelete: (token, outcome) => {
    const { state, live } = sync.settleDelete(slice(), token, outcome);
    apply(state);
    return live;
  },

  addGroup: (group) =>
    set((state) => {
      const groups = addById(state.groups, group);
      return groups === state.groups ? state : { groups };
    }),
  updateGroup: (group) =>
    set((state) => {
      const groups = replaceById(state.groups, group);
      return groups === state.groups ? state : { groups };
    }),
  removeGroup: (id) =>
    set((state) => {
      const groups = removeById(state.groups, id);
      return groups === state.groups ? state : { groups };
    }),

  addVote: (vote, source = "row") => {
    const word = voteWord.get(vote.id);
    // Its row arrives after the vote was taken back: the deletion is on its way.
    if (source === "row" && word && !word.here && Date.now() < word.until) return;
    setVoteWord(vote.id, true, source);
    set((state) => {
      const known = state.votes.some((v) => v.id === vote.id);
      // A row says more than a notice, which does not tell whose vote it is.
      if (known && source === "notice") return state;
      const votes = known ? replaceById(state.votes, vote) : [...state.votes, vote];
      return votes === state.votes ? state : { votes };
    });
  },
  removeVote: (id, source = "row") => {
    setVoteWord(id, false, source);
    set((state) => {
      const votes = removeById(state.votes, id);
      return votes === state.votes ? state : { votes };
    });
  },
  applyVoteSnapshot: (all, startedAt) => {
    // Words that this read, and with it every later one, already includes.
    voteWord.forEach((word, id) => {
      if (word.until < startedAt) voteWord.delete(id);
    });
    set((state) => {
      const rows = knownVotes(all, state.retro?.phase, state.participants);
      const read = new Map(rows.map((v) => [v.id, v]));
      const kept = state.votes
        .filter((v) => read.has(v.id) || voteWord.get(v.id)?.here)
        .map((v) => {
          const row = read.get(v.id);
          return row && !sameData(v, row) ? row : v;
        });
      const known = new Set(state.votes.map((v) => v.id));
      const votes = [...kept, ...rows.filter((v) => !known.has(v.id) && voteWord.get(v.id)?.here !== false)];
      const same = votes.length === state.votes.length && votes.every((v, i) => v === state.votes[i]);
      const complete = state.votesComplete || startedAt >= countedSince;
      if (complete !== state.votesComplete) return { votes, votesComplete: complete };
      return same ? state : { votes };
    });
  },

  keepUnsavedTexts: (texts) => {
    if (texts.length) set((state) => ({ unsavedTexts: [...state.unsavedTexts, ...texts] }));
  },
  takeUnsavedTexts: (retroId, userId) => {
    const mine = (t: UnsavedText) => t.retroId === retroId && t.userId === userId;
    const { unsavedTexts } = get();
    const taken = unsavedTexts.filter(mine);
    if (taken.length) set({ unsavedTexts: unsavedTexts.filter((t) => !mine(t)) });
    return taken;
  },

  setUserId: (userId) => set({ userId }),

  setDraft: (userId, draft) =>
    set((state) => {
      if (draft ? sameData(state.drafts[userId], draft) : !(userId in state.drafts))
        return state;
      const newDrafts = { ...state.drafts };
      if (draft) {
        newDrafts[userId] = draft;
      } else {
        delete newDrafts[userId];
      }
      return { drafts: newDrafts };
    }),

  setDrafts: (drafts) => set({ drafts }),

  // A new epoch, so answers to anything started before the reset are ignored.
  reset: () => {
    retroVersion = ++retroClock;
    voteWord.clear();
    viewer = null;
    countedSince = Infinity;
    set((state) => ({
      ...initialState,
      cardSync: freshSync(null, state.cardSync.epoch + 1),
    }));
  },
  };
});
