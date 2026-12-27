// Card synchronisation rules shared by the realtime hook, the safety poll and
// the write phase. Pure functions over the card list and its sync metadata, so
// the rules can be tested without React; the retro store wraps them.
//
// Sources, from most to least authoritative:
// - a complete snapshot read from the database (the safety poll);
// - postgres_changes rows (a committed change, but possibly late);
// - local optimistic mutations, until the server action answers;
// - broadcasts, which only hint that something is about to happen.
//
// Ordering uses a local clock: every change and every snapshot request takes
// the next tick. A snapshot never overrides anything that changed after it was
// requested, and an older snapshot never replaces a newer one.

import { LOOKS, type CardRow as Card, type FeedCard } from "@/lib/board-cards";

/** How a card looks. What is missing is not known, or stays as it is. */
export type CardLook = Partial<Pick<Card, (typeof LOOKS)[number]>>;
type Face = CardLook & Pick<Card, "content">;
const faceOf = (card: Card): Face => {
  const face: Face = { content: card.content };
  LOOKS.forEach((k) => { if (card[k] !== undefined) face[k] = card[k]; });
  return face;
};

/** How long a card seen only in a broadcast survives snapshots that lack it. */
export const BROADCAST_GRACE_MS = 15_000;
/** Deletions confirmed by a snapshot that are still remembered to block late events. */
export const MAX_CONFIRMED_DELETIONS = 500;
/**
 * Upper bound for each other kind of tracking entry. Snapshots normally prune
 * them; this only matters when snapshots keep failing for a long time.
 */
export const MAX_TRACKED_ENTRIES = 2_000;

/**
 * - ok / failed: the server answered.
 * - ambiguous: no answer (the request threw); the change may have been saved.
 * - unknown: a creation whose save could not be confirmed either way; the card
 *   stays as an unconfirmed placeholder until a snapshot or row decides.
 * - superseded: an edit replaced by a newer one before it was sent.
 */
export type MutationOutcome = "ok" | "failed" | "ambiguous" | "unknown" | "superseded";
export type CardMutationKind = "create" | "edit" | "delete";

export interface CardMutationToken {
  epoch: number;
  cardId: string;
  kind: CardMutationKind;
  rev: number;
  /** What the card says and how it looks with this edit. */
  face?: Face;
}

export interface SnapshotHandle {
  seq: number;
  startedAt: number;
}

interface PendingCard {
  /** Mutations sent and not yet answered. */
  inFlight: number;
  creating: boolean;
  /** A database row for this card arrived while it was being created: it is saved. */
  rowSeen: boolean;
  deleting: boolean;
  /** Latest edit revision issued. */
  rev: number;
  /** Revision whose content is on screen. */
  visibleRev: number;
  /** What the server accepted last, and its revision; the rollback target. */
  confirmed: Face;
  confirmedRev: number;
}

export interface CardSyncState {
  retroId: string | null;
  /** Changes on every mount and reset; tokens from another epoch are ignored. */
  epoch: number;
  clock: number;
  lastSnapshotSeq: number;
  /** Clock of the last change to a card that a snapshot must not undo. */
  touched: Record<string, number>;
  /** Cards known to be deleted. Unconfirmed ones wait for a snapshot. */
  deleted: Record<string, { seq: number; confirmed: boolean }>;
  /** Cards known only from a broadcast. */
  placeholders: Record<string, { seq: number; at: number }>;
  pending: Record<string, PendingCard>;
}

export interface CardState {
  cards: Card[];
  cardSync: CardSyncState;
}

/**
 * The part of the sync state the UI and tests read. The ordering clock and
 * the last applied snapshot live outside the observable store: they change on
 * every snapshot, and an unchanged snapshot must not notify subscribers.
 */
export type CardSyncView = Omit<CardSyncState, "clock" | "lastSnapshotSeq">;

export function emptyCardSync(retroId: string | null, epoch: number): CardSyncState {
  return {
    retroId,
    epoch,
    clock: 0,
    lastSnapshotSeq: 0,
    touched: {},
    deleted: {},
    placeholders: {},
    pending: {},
  };
}

// The database never stores empty content, so empty or missing content means
// "not known here" (broadcasts strip it) and never replaces known text.
const hasContent = (card: Partial<Card>) =>
  typeof card.content === "string" && card.content.length > 0;

// The author never changes, so a source that does not name one takes nothing away.
function merge(existing: Card | undefined, incoming: FeedCard): Card {
  const card = {
    ...existing,
    ...incoming,
    content: (hasContent(incoming) ? incoming.content : existing?.content) ?? "",
  } as Card;
  // Missing or null: hidden from this source, not "none". The store takes the looks
  // of others away when the texts close (withoutClosedTexts).
  LOOKS.forEach((k) => { if (!incoming[k] && existing?.[k]) card[k] = existing[k]; });
  // A read numbers all totals anew. The same total is no change: nobody has to render it.
  if (existing?.same_rev !== undefined && card.same_here === existing.same_here && card.same_mine === existing.same_mine)
    card.same_rev = existing.same_rev;
  if (!existing?.author_id || incoming.author_id) return card;
  return { ...card, author_id: existing.author_id, participant_id: existing.participant_id };
}

// Keeps the existing object when a merge changed nothing, so unchanged cards
// keep their identity across polls.
function sameCard(a: Card, b: Card) {
  const keys = Object.keys(b) as (keyof Card)[];
  return (
    keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k])
  );
}

/**
 * Beyond MAX_TRACKED_ENTRIES, drops the oldest entries (by sequence) down to
 * 90% of it, so the sort runs once per few hundred new entries, not every time.
 */
function cap<T>(record: Record<string, T>, seqOf: (value: T) => number): Record<string, T> {
  const size = Object.keys(record).length;
  if (size <= MAX_TRACKED_ENTRIES) return record;
  const keep = Math.floor(MAX_TRACKED_ENTRIES * 0.9);
  const next = { ...record };
  Object.entries(record)
    .sort((a, b) => seqOf(a[1]) - seqOf(b[1]))
    .slice(0, size - keep)
    .forEach(([id]) => delete next[id]);
  return next;
}
const capTouched = (touched: Record<string, number>) => cap(touched, (t) => t);
const capPlaceholders = (p: CardSyncState["placeholders"]) => cap(p, (x) => x.seq);

const omit = <T>(record: Record<string, T>, id: string) => {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
};

// The row of a card being created proves the insert committed.
function markRowSeen(pending: CardSyncState["pending"], id: string) {
  const p = pending[id];
  if (!p?.creating || p.rowSeen) return pending;
  return { ...pending, [id]: { ...p, rowSeen: true } };
}

const otherRetro = (sync: CardSyncState, card: Partial<Card>) =>
  !!sync.retroId && !!card.retro_id && card.retro_id !== sync.retroId;

function upsert(cards: Card[], card: Card): Card[] {
  const i = cards.findIndex((c) => c.id === card.id);
  if (i === -1) return [...cards, card];
  const next = cards.slice();
  next[i] = card;
  return next;
}

/**
 * Keeps the newest confirmed deletions within MAX_CONFIRMED_DELETIONS. Unconfirmed
 * ones are only dropped, oldest first, beyond MAX_TRACKED_ENTRIES (snapshots
 * failing for a long time); a late event may then resurrect such a card until
 * the next complete snapshot removes it again.
 */
function boundDeleted(deleted: CardSyncState["deleted"]) {
  const confirmed = Object.entries(deleted).filter(([, d]) => d.confirmed);
  let next = deleted;
  if (confirmed.length > MAX_CONFIRMED_DELETIONS) {
    next = { ...deleted };
    confirmed
      .sort((a, b) => a[1].seq - b[1].seq)
      .slice(0, confirmed.length - MAX_CONFIRMED_DELETIONS)
      .forEach(([id]) => delete next[id]);
  }
  return cap(next, (d) => d.seq);
}

// ------------------------------------------------------------ remote changes

/** A committed row from postgres_changes (INSERT or UPDATE). */
export function applyServerRow(state: CardState, row: FeedCard): CardState {
  const sync = state.cardSync;
  if (!row?.id || otherRetro(sync, row) || sync.deleted[row.id]) return state;
  const seq = sync.clock + 1;
  const existing = state.cards.find((c) => c.id === row.id);
  // Its total of "Same here" is older than the one that is known.
  const old = (row.same_rev ?? 0) < (existing?.same_rev ?? 0);
  let card = merge(existing, old ? { ...row, same_here: existing!.same_here, same_rev: existing!.same_rev } : row);
  // Kept here even if the total is the same: what is older than this row stays older.
  if (!old && row.same_rev !== undefined) card.same_rev = row.same_rev;
  const pending = sync.pending[row.id];
  // An echo of an earlier save must not replace text that is still being saved.
  if (existing && pending && pending.inFlight > 0) card = { ...card, ...faceOf(existing) };
  return {
    cards: upsert(state.cards, card),
    cardSync: {
      ...sync,
      pending: markRowSeen(sync.pending, row.id),
      clock: seq,
      touched: capTouched({ ...sync.touched, [row.id]: seq }),
      placeholders: omit(sync.placeholders, row.id),
    },
  };
}

/** A committed deletion from postgres_changes. */
export function applyServerDelete(state: CardState, id: string): CardState {
  if (!id) return state;
  const sync = state.cardSync;
  const seq = sync.clock + 1;
  return {
    cards: state.cards.filter((c) => c.id !== id),
    cardSync: {
      ...sync,
      clock: seq,
      deleted: boundDeleted({ ...sync.deleted, [id]: { seq, confirmed: false } }),
      placeholders: omit(sync.placeholders, id),
      touched: omit(sync.touched, id),
    },
  };
}

/**
 * A card announced by a broadcast. It carries no content and is no proof the
 * row exists, so it only adds a placeholder for a card not known yet.
 */
export function applyBroadcastCard(state: CardState, card: Card, now: number): CardState {
  const sync = state.cardSync;
  if (!card?.id || otherRetro(sync, card) || sync.deleted[card.id]) return state;
  if (state.cards.some((c) => c.id === card.id)) return state;
  const seq = sync.clock + 1;
  return {
    cards: [...state.cards, { ...card, content: "" }],
    cardSync: {
      ...sync,
      clock: seq,
      placeholders: capPlaceholders({ ...sync.placeholders, [card.id]: { seq, at: now } }),
    },
  };
}

/**
 * Legacy replace from clients that still swap a temporary id for the saved
 * one. Only a placeholder can be replaced; a known row is never removed by it.
 */
export function applyBroadcastReplace(state: CardState, oldId: string, card: Card, now: number): CardState {
  let next = state;
  if (oldId && oldId !== card?.id && state.cardSync.placeholders[oldId]) {
    next = {
      cards: state.cards.filter((c) => c.id !== oldId),
      cardSync: { ...state.cardSync, placeholders: omit(state.cardSync.placeholders, oldId) },
    };
  }
  return applyBroadcastCard(next, card, now);
}

/**
 * A deletion announced by a broadcast. The card is hidden, but a snapshot
 * requested afterwards that still has it brings it back.
 */
export function applyBroadcastDelete(state: CardState, id: string): CardState {
  const sync = state.cardSync;
  if (!id || sync.pending[id]) return state;
  return applyServerDelete(state, id);
}

/**
 * Single cards read because a row did not say everything about them. A card
 * that changed after the read began takes only the author from it.
 */
export function applyCardRead(state: CardState, rows: Card[], startedAt: number): CardState {
  const sync = state.cardSync;
  const seq = sync.clock + 1;
  let { cards, cardSync } = state;
  rows.forEach((row) => {
    if (!row?.id || otherRetro(sync, row) || sync.deleted[row.id]) return;
    const existing = cards.find((c) => c.id === row.id);
    const older = !!existing && (!!sync.pending[row.id] || (sync.touched[row.id] ?? 0) > startedAt);
    const card = older ? merge(row, existing) : merge(existing, row);
    if (existing && sameCard(existing, card)) return;
    cards = upsert(cards, card);
    cardSync = {
      ...cardSync,
      clock: seq,
      touched: capTouched({ ...cardSync.touched, [row.id]: seq }),
      placeholders: omit(cardSync.placeholders, row.id),
    };
  });
  return cards === state.cards ? state : { cards, cardSync };
}

// ------------------------------------------------------------ snapshots

export function beginSnapshot(state: CardState, now: number): { state: CardState; handle: SnapshotHandle } {
  const seq = state.cardSync.clock + 1;
  return {
    state: { ...state, cardSync: { ...state.cardSync, clock: seq } },
    handle: { seq, startedAt: now },
  };
}

/**
 * Reconciles the cards with a snapshot requested at `handle`. Rows are
 * applied unless something changed the card after the request. Cards missing
 * from the snapshot are removed only when it is complete, and never when they
 * are pending, changed after the request, or a broadcast placeholder still in
 * its grace period.
 */
export function applySnapshot(
  state: CardState,
  rows: Card[],
  handle: SnapshotHandle & { complete: boolean },
): CardState {
  const sync = state.cardSync;
  const { seq, startedAt, complete } = handle;
  if (seq <= sync.lastSnapshotSeq) return state; // older than one already applied

  const serverRows = new Map<string, Card>();
  rows.forEach((r) => {
    if (r?.id && !otherRetro(sync, r)) serverRows.set(r.id, r);
  });
  const changedSince = (id: string) => (sync.touched[id] ?? 0) > seq;
  const placeholders = { ...sync.placeholders };
  const deleted = { ...sync.deleted };
  let pending = sync.pending;

  const cards: Card[] = [];
  state.cards.forEach((card) => {
    const row = serverRows.get(card.id);
    if (sync.pending[card.id] || changedSince(card.id)) {
      if (row) pending = markRowSeen(pending, card.id);
      cards.push(card);
    } else if (row) {
      const merged = merge(card, row);
      cards.push(sameCard(card, merged) ? card : merged);
      delete placeholders[card.id];
    } else if (!complete) {
      cards.push(card);
    } else {
      const placeholder = placeholders[card.id];
      if (placeholder && (placeholder.seq > seq || startedAt < placeholder.at + BROADCAST_GRACE_MS)) {
        cards.push(card);
      } else {
        // Gone as of this snapshot: late events and broadcasts must not bring
        // it back. A later snapshot that has the row again still does.
        delete placeholders[card.id];
        deleted[card.id] = { seq, confirmed: true };
      }
    }
  });

  const known = new Set(state.cards.map((c) => c.id));
  serverRows.forEach((row, id) => {
    if (known.has(id) || changedSince(id)) return;
    const deletion = deleted[id];
    if (deletion && deletion.seq > seq) return; // deleted after the request
    // The row outlived a deletion known before the request: it is really there.
    delete deleted[id];
    cards.push(merge(undefined, row));
  });

  if (complete) {
    Object.entries(deleted).forEach(([id, d]) => {
      if (!d.confirmed && d.seq < seq && !serverRows.has(id)) deleted[id] = { ...d, confirmed: true };
    });
  }

  const unchanged =
    cards.length === state.cards.length &&
    cards.every((c, i) => c === state.cards[i]);

  const touched: Record<string, number> = {};
  Object.entries(sync.touched).forEach(([id, t]) => {
    if (t > seq) touched[id] = t; // older entries can no longer matter
  });
  const bounded = boundDeleted(deleted);

  // Unchanged parts keep their identity, so an unchanged snapshot changes
  // nothing a subscriber can see (see the retro store).
  return {
    cards: unchanged ? state.cards : cards,
    cardSync: {
      ...sync,
      pending,
      lastSnapshotSeq: seq,
      touched: sameRecord(touched, sync.touched) ? sync.touched : touched,
      placeholders: sameRecord(placeholders, sync.placeholders) ? sync.placeholders : placeholders,
      deleted: sameRecord(bounded, sync.deleted) ? sync.deleted : bounded,
    },
  };
}

function sameRecord<T>(a: Record<string, T>, b: Record<string, T>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && a[k] === b[k]);
}

export interface CardSnapshotChanges {
  added: string[];
  removed: string[];
  updated: string[];
}

/**
 * Cards a snapshot added, removed or changed. A placeholder removed after its
 * grace period was never a database row, so it is not counted.
 */
export function snapshotChanges(before: CardState, after: CardState): CardSnapshotChanges {
  const changes: CardSnapshotChanges = { added: [], removed: [], updated: [] };
  if (before.cards === after.cards) return changes;
  const prev = new Map(before.cards.map((c) => [c.id, c]));
  const next = new Set<string>();
  after.cards.forEach((c) => {
    next.add(c.id);
    const old = prev.get(c.id);
    if (!old) changes.added.push(c.id);
    else if (old !== c) changes.updated.push(c.id);
  });
  prev.forEach((_, id) => {
    if (!next.has(id) && !before.cardSync.placeholders[id]) changes.removed.push(id);
  });
  return changes;
}

// ------------------------------------------------------------ local mutations

function touch(sync: CardSyncState, id: string): CardSyncState {
  const seq = sync.clock + 1;
  return { ...sync, clock: seq, touched: capTouched({ ...sync.touched, [id]: seq }) };
}

function finish(sync: CardSyncState, id: string, pending: PendingCard): CardSyncState {
  const rest = { ...pending, inFlight: pending.inFlight - 1 };
  const next = touch(sync, id);
  return {
    ...next,
    pending: rest.inFlight > 0 ? { ...next.pending, [id]: rest } : omit(next.pending, id),
  };
}

const live = (state: CardState, token: CardMutationToken) =>
  token.epoch === state.cardSync.epoch && !!state.cardSync.pending[token.cardId];

export function beginCreate(state: CardState, card: Card): { state: CardState; token: CardMutationToken } {
  const sync = touch(state.cardSync, card.id);
  const pending: PendingCard = {
    inFlight: 1,
    creating: true,
    rowSeen: false,
    deleting: false,
    rev: 0,
    visibleRev: 0,
    confirmed: faceOf(card),
    confirmedRev: 0,
  };
  return {
    state: {
      cards: upsert(state.cards, card),
      cardSync: { ...sync, pending: { ...sync.pending, [card.id]: pending } },
    },
    token: { epoch: sync.epoch, cardId: card.id, kind: "create", rev: 0 },
  };
}

/**
 * Settles a creation. A failure removes the card; so does an ambiguous one,
 * and the card comes back from postgres_changes or a later snapshot if the
 * insert did commit. An unknown one keeps the card as an unconfirmed
 * placeholder: a row confirms it, and a complete snapshot requested after its
 * grace period removes it. If a database row for the card was seen meanwhile,
 * the insert committed, whatever the action answered: the card is saved.
 * `saved` tells the caller whether the card ended up saved.
 */
export function settleCreate(
  state: CardState,
  token: CardMutationToken,
  requested: MutationOutcome,
  saved?: Card,
  now = 0,
): { state: CardState; live: boolean; saved: boolean } {
  if (!live(state, token)) return { state, live: false, saved: false };
  const id = token.cardId;
  const outcome = state.cardSync.pending[id].rowSeen ? "ok" : requested;
  const pending = { ...state.cardSync.pending[id], creating: false };
  let cards = state.cards;
  let sync = finish(state.cardSync, id, pending);

  if (outcome === "ok" && saved) {
    if (saved.id !== id) cards = cards.filter((c) => c.id !== id); // server chose its own id
    if (!sync.deleted[saved.id]) {
      cards = upsert(cards, merge(cards.find((c) => c.id === saved.id), saved));
      sync = saved.id === id ? sync : touch(sync, saved.id);
    }
  } else if (outcome === "unknown") {
    if (cards.some((c) => c.id === id) && !sync.deleted[id]) {
      sync = {
        ...sync,
        placeholders: capPlaceholders({ ...sync.placeholders, [id]: { seq: sync.clock, at: now } }),
      };
    }
  } else if (outcome !== "ok") {
    cards = cards.filter((c) => c.id !== id);
  }
  return { state: { cards, cardSync: sync }, live: true, saved: outcome === "ok" };
}

export function beginEdit(
  state: CardState,
  id: string,
  content: string,
  look?: CardLook,
): { state: CardState; token: CardMutationToken } | null {
  const card = state.cards.find((c) => c.id === id);
  if (!card || state.cardSync.deleted[id]) return null;
  const face = { ...faceOf(card), ...look, content };
  const sync = touch(state.cardSync, id);
  const prev = sync.pending[id];
  const rev = (prev?.rev ?? 0) + 1;
  const pending: PendingCard = {
    inFlight: (prev?.inFlight ?? 0) + 1,
    creating: prev?.creating ?? false,
    rowSeen: prev?.rowSeen ?? false,
    deleting: prev?.deleting ?? false,
    rev,
    visibleRev: rev,
    confirmed: prev?.confirmed ?? faceOf(card),
    confirmedRev: prev?.confirmedRev ?? 0,
  };
  return {
    state: {
      cards: upsert(state.cards, { ...card, ...face }),
      cardSync: { ...sync, pending: { ...sync.pending, [id]: pending } },
    },
    token: { epoch: sync.epoch, cardId: id, kind: "edit", rev, face },
  };
}

/**
 * Settles an edit by revision. A save shows its text unless a newer edit is
 * on screen; a failure rolls back to the last accepted text only when its own
 * edit is the one on screen, so it never undoes a newer edit. `saved`: the look as the
 * database has it now, which takes no change of it once writing is over.
 */
export function settleEdit(
  state: CardState,
  token: CardMutationToken,
  outcome: MutationOutcome,
  saved?: CardLook,
): { state: CardState; live: boolean; rolledBack: boolean } {
  if (!live(state, token)) return { state, live: false, rolledBack: false };
  const id = token.cardId;
  const pending = { ...state.cardSync.pending[id] };
  let shown: Face | null = null;
  if (outcome === "superseded") {
    // Never sent: nothing to confirm or roll back.
  } else if (outcome === "ok") {
    const face = token.face && { ...token.face, ...saved };
    if (token.rev > pending.confirmedRev) {
      pending.confirmedRev = token.rev;
      pending.confirmed = face ?? pending.confirmed;
    }
    if (pending.visibleRev < token.rev) {
      pending.visibleRev = token.rev;
      shown = face ?? null;
    } else if (pending.visibleRev === token.rev && saved) shown = face ?? null;
  } else if (pending.visibleRev === token.rev) {
    pending.visibleRev = pending.confirmedRev;
    shown = pending.confirmed;
  }
  const rolledBack = outcome !== "ok" && shown !== null;
  const cards =
    shown === null
      ? state.cards
      : state.cards.map((c) => (c.id === id ? { ...c, ...shown } : c));
  return {
    state: { cards, cardSync: finish(state.cardSync, id, pending) },
    live: true,
    rolledBack,
  };
}

export function beginDelete(
  state: CardState,
  id: string,
): { state: CardState; token: CardMutationToken } | null {
  if (!state.cards.some((c) => c.id === id)) return null;
  const sync = touch(state.cardSync, id);
  const prev = sync.pending[id];
  const card = state.cards.find((c) => c.id === id)!;
  const pending: PendingCard = {
    inFlight: (prev?.inFlight ?? 0) + 1,
    creating: prev?.creating ?? false,
    rowSeen: prev?.rowSeen ?? false,
    deleting: true,
    rev: prev?.rev ?? 0,
    visibleRev: prev?.visibleRev ?? 0,
    confirmed: prev?.confirmed ?? faceOf(card),
    confirmedRev: prev?.confirmedRev ?? 0,
  };
  return {
    state: { ...state, cardSync: { ...sync, pending: { ...sync.pending, [id]: pending } } },
    token: { epoch: sync.epoch, cardId: id, kind: "delete", rev: pending.rev },
  };
}

/** Settles a deletion. Only a confirmed one removes the card. */
export function settleDelete(
  state: CardState,
  token: CardMutationToken,
  outcome: MutationOutcome,
): { state: CardState; live: boolean } {
  if (!live(state, token)) return { state, live: false };
  const id = token.cardId;
  const pending = { ...state.cardSync.pending[id], deleting: false };
  let sync = finish(state.cardSync, id, pending);
  let cards = state.cards;
  if (outcome === "ok") {
    const seq = sync.clock + 1;
    cards = cards.filter((c) => c.id !== id);
    sync = {
      ...sync,
      clock: seq,
      deleted: boundDeleted({ ...sync.deleted, [id]: { seq, confirmed: false } }),
      placeholders: omit(sync.placeholders, id),
    };
  }
  return { state: { cards, cardSync: sync }, live: true };
}
