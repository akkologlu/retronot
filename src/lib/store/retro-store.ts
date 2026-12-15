import { create } from "zustand";
import { Database } from "@/types/supabase";
import type { RealtimeChannel } from "@supabase/supabase-js";
import * as sync from "@/lib/store/card-sync";
import type {
  CardMutationToken,
  CardSyncState,
  MutationOutcome,
  SnapshotHandle,
} from "@/lib/store/card-sync";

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

interface RetroState {
  retro: Retro | null;
  localDiscussionCard: { cardId: string | null; until: number } | null;
  participants: Participant[];
  cards: Card[];
  groups: Group[];
  votes: Vote[];
  actionItems: ActionItem[];
  participantUsers: Record<string, ParticipantUser>;

  setRetro: (retro: Retro) => void;
  applyServerRetro: (retro: Retro) => void;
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
  cardSync: CardSyncState;
  beginCardSync: (retroId: string) => void;
  applyServerCard: (row: Card) => void;
  applyServerCardDelete: (id: string) => void;
  applyBroadcastCard: (card: Card) => void;
  applyBroadcastCardReplace: (oldId: string, card: Card) => void;
  applyBroadcastCardDelete: (id: string) => void;
  beginCardSnapshot: () => SnapshotHandle;
  applyCardSnapshot: (
    rows: Card[],
    handle: SnapshotHandle & { complete: boolean },
  ) => void;
  beginCardCreate: (card: Card) => CardMutationToken;
  /** `saved`: the card ended up saved (answered, or its row was seen meanwhile). */
  settleCardCreate: (
    token: CardMutationToken,
    outcome: MutationOutcome,
    saved?: Card,
  ) => { live: boolean; saved: boolean };
  beginCardEdit: (id: string, content: string) => CardMutationToken | null;
  /** `rolledBack`: the failed edit was on screen and was undone. */
  settleCardEdit: (
    token: CardMutationToken,
    outcome: MutationOutcome,
  ) => { live: boolean; rolledBack: boolean };
  beginCardDelete: (id: string) => CardMutationToken | null;
  settleCardDelete: (
    token: CardMutationToken,
    outcome: MutationOutcome,
  ) => boolean;

  addGroup: (group: Group) => void;
  updateGroup: (group: Group) => void;
  removeGroup: (id: string) => void;

  addVote: (vote: Vote) => void;
  removeVote: (id: string) => void;
  pendingVoteIds: Set<string>;
  addPendingVoteId: (id: string) => void;
  removePendingVoteId: (id: string) => void;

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
  localDiscussionCard: null,
  participants: [],
  cards: [],
  groups: [],
  votes: [],
  actionItems: [],
  participantUsers: {},
  drafts: {},
  realtimeChannel: null,
  pendingVoteIds: new Set<string>(),
};

type CardSlice = Pick<RetroState, "cards" | "cardSync">;
const cardSlice = ({ cards, cardSync }: CardSlice): CardSlice => ({
  cards,
  cardSync,
});

export const useRetroStore = create<RetroState>((set, get) => {
  // Writes the card slice only when a rule changed it.
  const apply = (next: CardSlice) => {
    const current = get();
    if (next.cards !== current.cards || next.cardSync !== current.cardSync)
      set(cardSlice(next));
  };
  const slice = () => cardSlice(get());

  return {
  ...initialState,
  cardSync: sync.emptyCardSync(null, 0),

  setRetro: (retro) => set({ retro }),
  applyServerRetro: (retro) =>
    set((state) => {
      const guard = state.localDiscussionCard;
      if (guard && Date.now() < guard.until) {
        return {
          retro: { ...retro, current_discussion_card_id: guard.cardId },
        };
      }
      return { retro, localDiscussionCard: null };
    }),
  setLocalDiscussionCard: (cardId) =>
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
    ),
  setParticipants: (participants) => set({ participants }),
  setParticipantUsers: (participantUsers) => set({ participantUsers }),
  setCards: (cards) => set({ cards }),
  setGroups: (groups) => set({ groups }),
  setVotes: (votes) => set({ votes }),
  setActionItems: (actionItems) => set({ actionItems }),
  addActionItem: (item) =>
    set((state) => ({
      actionItems: state.actionItems.some((i) => i.id === item.id)
        ? state.actionItems
        : [...state.actionItems, item],
    })),
  updateActionItem: (item) =>
    set((state) => ({
      actionItems: state.actionItems.map((i) => (i.id === item.id ? item : i)),
    })),
  removeActionItem: (id) =>
    set((state) => ({
      actionItems: state.actionItems.filter((i) => i.id !== id),
    })),
  setRealtimeChannel: (realtimeChannel) => set({ realtimeChannel }),

  addParticipant: (participant) =>
    set((state) => ({
      participants: state.participants.some((p) => p.id === participant.id)
        ? state.participants
        : [...state.participants, participant],
    })),
  removeParticipant: (id) =>
    set((state) => ({
      participants: state.participants.filter((p) => p.id !== id),
    })),
  updateParticipant: (participant) =>
    set((state) => ({
      participants: state.participants.map((p) =>
        p.id === participant.id ? { ...p, ...participant } : p,
      ),
    })),
  setParticipantOnline: (userId, online) =>
    set((state) => ({
      participants: state.participants.map((p) =>
        p.user_id === userId ? { ...p, online } : p,
      ),
    })),

  addCard: (card) =>
    set((state) => ({
      cards: state.cards.some((c) => c.id === card.id)
        ? state.cards
        : [...state.cards, card],
    })),
  updateCard: (card) =>
    set((state) => ({
      cards: state.cards.map((c) => (c.id === card.id ? card : c)),
    })),
  removeCard: (id) =>
    set((state) => ({ cards: state.cards.filter((c) => c.id !== id) })),

  beginCardSync: (retroId) =>
    set((state) => ({
      cardSync: sync.emptyCardSync(retroId, state.cardSync.epoch + 1),
    })),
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
  applyCardSnapshot: (rows, handle) =>
    apply(sync.applySnapshot(slice(), rows, handle)),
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
  beginCardEdit: (id, content) => {
    const begun = sync.beginEdit(slice(), id, content);
    if (!begun) return null;
    apply(begun.state);
    return begun.token;
  },
  settleCardEdit: (token, outcome) => {
    const { state, live, rolledBack } = sync.settleEdit(slice(), token, outcome);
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
    set((state) => ({
      groups: state.groups.some((g) => g.id === group.id)
        ? state.groups
        : [...state.groups, group],
    })),
  updateGroup: (group) =>
    set((state) => ({
      groups: state.groups.map((g) => (g.id === group.id ? group : g)),
    })),
  removeGroup: (id) =>
    set((state) => ({ groups: state.groups.filter((g) => g.id !== id) })),

  addVote: (vote) =>
    set((state) => ({
      votes: state.votes.some((v) => v.id === vote.id)
        ? state.votes
        : [...state.votes, vote],
    })),
  removeVote: (id) =>
    set((state) => ({ votes: state.votes.filter((v) => v.id !== id) })),
  addPendingVoteId: (id) =>
    set((state) => {
      const next = new Set(state.pendingVoteIds);
      next.add(id);
      return { pendingVoteIds: next };
    }),
  removePendingVoteId: (id) =>
    set((state) => {
      const next = new Set(state.pendingVoteIds);
      next.delete(id);
      return { pendingVoteIds: next };
    }),

  setDraft: (userId, draft) =>
    set((state) => {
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
  reset: () =>
    set((state) => ({
      ...initialState,
      cardSync: sync.emptyCardSync(null, state.cardSync.epoch + 1),
    })),
  };
});
