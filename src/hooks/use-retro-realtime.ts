import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { LOCAL_DISCUSSION_CARD_GUARD_MS, useRetroStore } from "@/lib/store/retro-store";
import { usePresenceStore } from "@/lib/store/presence-store";
import { autoTransferModerator } from "@/app/actions/retro";
import { HEARTBEAT_MS, sendHeartbeat } from "@/lib/heartbeat";
import { TYPING_EXPIRES_MS, type TypingDraft } from "@/lib/typing-signal";
import { BROADCAST_GRACE_MS } from "@/lib/store/card-sync";
import { feedCard, placeholderFor, readThemedCards, textChanged, textsAreOpen, votesAreCounted, type CardRow, type FeedCard } from "@/lib/board-cards";
import { isClosed, shownParticipants } from "@/lib/participants";
import { sameData } from "@/lib/same-data";
import { createModeratorClaim } from "@/lib/realtime/moderator-claim";
import { privateRetroChannel, readTyping } from "@/lib/realtime/retro-channel";
import { createEngagementSync, ENGAGEMENT_EVENT, type EngagementSync } from "@/lib/engagement/sync";
import { NOT_OFFERED } from "@/lib/engagement/offered";
import {
  DRIFT_CONFIRM_MS,
  DRIFT_WINDOW_MS,
  nextPoll,
  pollMode,
  type PollScope,
} from "@/lib/realtime/poll-schedule";
import type { Database } from "@/types/supabase";
import type { RealtimeChannel } from "@supabase/supabase-js";

type ParticipantRow = Database["public"]["Tables"]["retro_participants"]["Row"];
type GroupRow = Database["public"]["Tables"]["retro_groups"]["Row"];
type VoteRow = Database["public"]["Tables"]["retro_votes"]["Row"];
type ActionItemRow = Database["public"]["Tables"]["action_items"]["Row"];
type RetroRow = Database["public"]["Tables"]["retros"]["Row"];

type PresenceEntry = {
  user_id?: string;
  draft?: { column: string; length: number } | null;
};

function presentUserIds(channel: RealtimeChannel) {
  return Object.values(channel.presenceState())
    .flat()
    .map((entry) => (entry as PresenceEntry)?.user_id)
    .filter((uid): uid is string => typeof uid === "string" && !!uid);
}

// The safety poll follows an adaptive schedule (poll-schedule.ts). A poll that
// has received no answer for POLL_STALL_MS is abandoned so a hung request
// cannot stop syncing for good; a slow poll that keeps receiving pages (a
// large board) is left to finish.
export const POLL_STALL_MS = 15_000;
// Events remembered for drift detection, beyond which old ones are dropped.
const MAX_EVENT_KEYS = 5_000;
// Cards are read in id order, a page at a time. The server may return fewer
// rows than asked for (its own row cap), so paging never assumes a page size.
const CARD_PAGE_SIZE = 1_000;
const MAX_CARD_PAGES = 100;
// Single cards read at once, and how long a first one waits for others.
const MAX_CARDS_ASKED = 50;
const ASK_CARDS_AFTER_MS = 50;
/** Repeated notices make a page read the same card at most this often. */
const REVEAL_NOTICE_MS = 5_000;
/** Texts or votes that should be open but did not come: another try after this, then after twice as long, … */
const TEXT_RETRY_MS = 2_000;
const MAX_TEXT_RETRIES = 3;

/** Time a user who left presence still counts as online: a refresh or a short network loss is no departure. */
const OFFLINE_GRACE_MS = 5_000;
/** Waits before another try when the server did not take note of this user's presence. */
const TRACK_RETRY_MS = 5_000;
/**
 * The server checks the access again whenever the connection brings a new token.
 * If that fails it closes the channel, and the library does not join it again.
 */
const REOPEN_MS = 5_000;
/** An announced discussion card that no row confirms within this time: the database is asked. */
const DISCUSSION_CONFIRM_MS = LOCAL_DISCUSSION_CARD_GUARD_MS + 500;
/** The page is told at most this often that this user is not a participant. */
const ACCESS_LOST_MS = 30_000;

// An unmount may be followed by a remount (Back can briefly leave the retro
// route), so the away signal waits and is cancelled if the retro mounts again.
// Sending it at once could reach the server after the remount's first beat.
const AWAY_DELAY_MS = 3_000;
const pendingAway = new Map<string, ReturnType<typeof setTimeout>>();
// Opening or reloading a retro signs off the previous page through the app's
// server, which can take longer than the new page's first beat and then deletes
// it. Two early extra beats restore it, instead of leaving a present moderator
// without one until the next regular beat.
const FOLLOW_UP_BEATS_MS = [2_000, 6_000];

/** `onAccessLost`: a read says that this user does not take part in the retro (any more). */
export function useRetroRealtime(retroId: string, userId?: string, onAccessLost?: () => void) {
  const supabase = createClient();

  const {
    applyServerCard,
    applyServerCardDelete,
    applyBroadcastCard,
    applyBroadcastCardReplace,
    applyBroadcastCardDelete,
    addParticipant,
    updateParticipant,
    removeParticipant,
    setParticipantOnline,
    addGroup,
    updateGroup,
    removeGroup,
    addVote,
    removeVote,
    addActionItem,
    updateActionItem,
    removeActionItem,
    applyServerRetro,
    setLocalDiscussionCard,
    setDraft,
    setRealtimeChannel,
    reset,
  } = useRetroStore();

  const accessLost = useRef(onAccessLost);
  useEffect(() => { accessLost.current = onAccessLost; });
  // This user's tabs in the retro, as presence lists them; null while unknown.
  const ownTabs = useRef<number | null>(null);
  // Whether a user counts as online, for participant rows that arrive.
  const isOnline = useRef((uid: string | null) => !!uid && uid === userId);
  // Participant rows realtime reported: a list read before that is older for them.
  const participantEvents = useRef({ count: 0, last: new Map<string, number>() });
  // The channel's state, as the poll's schedule needs it.
  const connection = useRef<{ status: "connecting" | "subscribed" | "disconnected"; joins: number }>({
    status: "connecting",
    joins: 0,
  });
  // Moods, polls and reactions: read along with the poll, but not as often.
  const engagement = useRef<EngagementSync | null>(null);
  // Set by the poll effect: what the channel tells it.
  const pollControl = useRef<{
    subscribed: () => void;
    /** Realtime sent a retro row that seems outdated: the database decides. */
    checkRetro: () => void;
    /** This user's participant row was deleted: the database is asked. */
    checkAccess: () => void;
    inputsChanged: () => void;
    /** A realtime event for a row: its new values, or null for a deletion. */
    noteEvent: (key: string, row: object | null) => void;
  } | null>(null);

  useEffect(() => {
    // Answers that arrive after this effect is cleaned up (unmount or another
    // retro) must not touch the store, which by then belongs to someone else.
    let active = true;
    connection.current = { status: "connecting", joins: 0 };
    useRetroStore.getState().beginCardSync(retroId, userId);
    const playful = createEngagementSync(supabase, retroId);
    engagement.current = playful;
    // Typing indicators end by themselves: the signal that ends one can get lost.
    const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const showDraft = (uid: string, draft: TypingDraft | null) => {
      clearTimeout(draftTimers.get(uid));
      draftTimers.delete(uid);
      setDraft(uid, draft);
      if (draft) {
        draftTimers.set(uid, setTimeout(() => showDraft(uid, null), TYPING_EXPIRES_MS));
      }
    };
    // A database event for a row: realtime is delivering it (drift detection).
    const noteEvent = (table: string, payload: { eventType?: string; new?: object; old?: object }) => {
      const deleted = payload.eventType === "DELETE";
      const row = (deleted ? payload.old : payload.new) as { id?: string } | undefined;
      pollControl.current?.noteEvent(
        table === "retros" ? "retros" : `${table}:${row?.id}`,
        deleted ? null : (row ?? null),
      );
    };
    // The channel in use; another one takes its place when the server closes it.
    let channel: RealtimeChannel;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    // What an announcement says stands until the database has had its say.
    let discussionTimer: ReturnType<typeof setTimeout> | undefined;

    // Rows do not say who wrote a card, nor what it says. Where that matters, for
    // a card this user wrote or changed in another tab, one whose text changed
    // and one just revealed, the card itself is read: several together, one read
    // at a time. If it fails, the poll brings it.
    const asked = new Map<string, "row" | "reveal">();
    let asking = false;
    const noticedAt = new Map<string, number>();
    const isRevealed = (id: string) => {
      const card = useRetroStore.getState().cards.find((c) => c.id === id);
      return !card || (card.author_revealed && !!card.author_id);
    };
    const askForCard = async (id: string, why: "row" | "reveal") => {
      if (asked.get(id) !== "row") asked.set(id, why);
      if (asking) return;
      asking = true;
      while (active && asked.size) {
        await new Promise((done) => setTimeout(done, ASK_CARDS_AFTER_MS));
        const ids = [...asked].slice(0, MAX_CARDS_ASKED);
        ids.forEach(([x]) => asked.delete(x));
        const open = ids.filter(([x, reason]) => reason === "row" || !isRevealed(x)).map(([x]) => x);
        if (!active || !open.length) continue;
        const handle = useRetroStore.getState().beginCardSnapshot();
        try {
          const { data } = await readThemedCards((name) => supabase.rpc(name, { p_retro_id: retroId }, { get: true }).in("id", open));
          if (active && Array.isArray(data)) useRetroStore.getState().applyCardRead(data as CardRow[], handle);
        } catch {
          // Like a failed answer: the poll brings it.
        }
      }
      asking = false;
    };

    // ---- presence: the only source for who is online. The database column is
    // set once, at joining, and never cleared.
    const leaving = new Map<string, ReturnType<typeof setTimeout>>();
    let listed = false; // the server has sent its list on this connection
    let present: Set<string> | null = null; // null: not known at the moment
    const { setPresence } = usePresenceStore.getState();
    setPresence("connecting");
    ownTabs.current = null;
    participantEvents.current = { count: 0, last: new Map() };
    isOnline.current = (uid) =>
      !!uid && (uid === userId || leaving.has(uid) || !!present?.has(uid));

    // Claims the moderator role once the moderator has been absent for a while
    // and this user is the longest-joined participant present.
    const claim = createModeratorClaim(
      () => {
        const { retro, participants } = useRetroStore.getState();
        if (!present || !userId || retro?.id !== retroId) return null;
        if (retro.phase === "summary" || retro.archived_at) return null;
        const moderatorId = retro.moderator_id ?? retro.created_by;
        if (!moderatorId || moderatorId === userId || present.has(moderatorId)) return null;
        // The database refuses who has left the team, even while their page is still open.
        const [successor] = shownParticipants(retro, participants)
          .filter((p) => p.user_id && present!.has(p.user_id))
          .sort((a, b) => new Date(a.joined_at).getTime() - new Date(b.joined_at).getTime());
        return successor?.user_id === userId ? moderatorId : null;
      },
      () => autoTransferModerator(retroId, userId!),
    );

    // Known only while the channel is joined, the server's list has arrived and
    // this user is on it: the first list is sent before one's own arrival and
    // may still lack others. Until then nobody's absence means anything, and
    // the last known values stay as they are.
    const updatePresence = () => {
      const ids = presentUserIds(channel);
      const known =
        connection.current.status === "subscribed" &&
        listed &&
        navigator.onLine !== false &&
        (!userId || ids.includes(userId));
      present = known ? new Set(ids) : null;
      ownTabs.current = known ? ids.filter((uid) => uid === userId).length : null;
      if (!present) {
        leaving.forEach((t) => clearTimeout(t));
        leaving.clear();
        const down = connection.current.status === "disconnected" || navigator.onLine === false;
        const was = usePresenceStore.getState().presence;
        setPresence(was === "connecting" && !down ? "connecting" : "disconnected");
      } else {
        const here = present;
        useRetroStore.getState().participants.forEach(({ user_id: uid, online }) => {
          if (!uid || uid === userId) return;
          if (here.has(uid)) {
            clearTimeout(leaving.get(uid));
            leaving.delete(uid);
            setParticipantOnline(uid, true);
          } else if (online && !leaving.has(uid)) {
            leaving.set(
              uid,
              setTimeout(() => {
                leaving.delete(uid);
                setParticipantOnline(uid, false);
              }, OFFLINE_GRACE_MS),
            );
          }
        });
        setPresence("synced", [...here].sort());
      }
      claim.update();
    };
    // The page starts with the database's values.
    useRetroStore.getState().participants.forEach(({ user_id: uid }) => {
      if (uid) setParticipantOnline(uid, isOnline.current(uid));
    });
    const unsubscribeClaim = useRetroStore.subscribe((state, prev) => {
      if (state.retro !== prev.retro || state.participants !== prev.participants) claim.update();
    });
    window.addEventListener("online", updatePresence);
    window.addEventListener("offline", updatePresence);

    // Re-track presence on every (re)connect so the user stays visible.
    let trackTimer: ReturnType<typeof setTimeout> | undefined;
    const track = async () => {
      clearTimeout(trackTimer);
      const joins = connection.current.joins;
      const current = () =>
        active && connection.current.status === "subscribed" && connection.current.joins === joins;
      const answer = await channel.track({ user_id: userId, draft: null }).catch(() => "error");
      if (answer !== "ok" && current())
        trackTimer = setTimeout(() => { if (current()) void track(); }, TRACK_RETRY_MS);
    };

    // Whoever is in the retro can send anything here: what arrives in a broadcast
    // or in presence is checked for its shape, and changes only what is shown.
    const listen = (current: RealtimeChannel) => current
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "retro_cards",
          filter: `retro_id=eq.${retroId}`,
        },
        (payload) => {
          if (payload.eventType === "DELETE") {
            noteEvent("retro_cards", payload);
            applyServerCardDelete((payload.old as Partial<CardRow>).id!);
            return;
          }
          const newCard = feedCard(payload.new as FeedCard, userId);
          noteEvent("retro_cards", { ...payload, new: newCard });
          const find = () => useRetroStore.getState().cards.find((c) => c.id === newCard.id);
          const before = find();
          applyServerCard(newCard);
          const card = find();
          if (card && !card.author_id) {
            // While people write, only one's own cards are delivered. A card
            // known from its announcement alone has no text either.
            const unknown = !before?.content || !textsAreOpen(useRetroStore.getState().retro?.phase);
            if (card.author_revealed) void askForCard(card.id, "reveal");
            else if (unknown && !("author_id" in payload.new)) void askForCard(card.id, "row");
          }
          if (payload.eventType === "UPDATE") {
            if (card && textChanged(newCard, payload.old)) void askForCard(card.id, "row");
            if (newCard.group_id) {
              const currentGroups = useRetroStore.getState().groups;
              const groupExists = currentGroups.some(
                (g) => g.id === newCard.group_id,
              );
              if (!groupExists) {
                supabase
                  .from("retro_groups")
                  .select("*")
                  .eq("id", newCard.group_id)
                  .single()
                  .then(({ data, error }) => {
                    if (active && data && !error) addGroup(data as GroupRow);
                  });
              }
            }
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "retro_participants",
          filter: `retro_id=eq.${retroId}`,
        },
        (payload) => {
          noteEvent("retro_participants", payload);
          const changed = (payload.eventType === "DELETE" ? payload.old : payload.new) as { id: string };
          participantEvents.current.last.set(changed.id, ++participantEvents.current.count);
          if (payload.eventType === "INSERT") {
            supabase
              .from("retro_participants")
              .select("*, users(*)")
              .eq("id", (payload.new as ParticipantRow).id)
              .single()
              .then(({ data }) => {
                if (active && data)
                  addParticipant({
                    ...(data as ParticipantRow & { users: unknown }),
                    online: isOnline.current(data.user_id),
                  });
              });
          }
          if (payload.eventType === "UPDATE") {
            const row = payload.new as ParticipantRow;
            const existing = useRetroStore
              .getState()
              .participants.find((p) => p.id === row.id);
            updateParticipant({ ...row, online: existing?.online ?? isOnline.current(row.user_id) });
          }
          if (payload.eventType === "DELETE") {
            const mine = useRetroStore.getState().participants.find((p) => p.id === changed.id)?.user_id === userId;
            if (userId && mine) pollControl.current?.checkAccess();
            else removeParticipant(changed.id);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "retro_groups",
          filter: `retro_id=eq.${retroId}`,
        },
        (payload) => {
          noteEvent("retro_groups", payload);
          if (payload.eventType === "INSERT") addGroup(payload.new as GroupRow);
          if (payload.eventType === "UPDATE")
            updateGroup(payload.new as GroupRow);
          if (payload.eventType === "DELETE")
            removeGroup((payload.old as Partial<GroupRow>).id!);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "retro_votes",
          filter: `retro_id=eq.${retroId}`,
        },
        (payload) => {
          noteEvent("retro_votes", payload);
          if (payload.eventType === "INSERT") addVote(payload.new as VoteRow);
          if (payload.eventType === "DELETE")
            removeVote((payload.old as Partial<VoteRow>).id!);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "retros",
          filter: `id=eq.${retroId}`,
        },
        (payload) => {
          noteEvent("retros", payload);
          clearTimeout(discussionTimer);
          if (!applyServerRetro(payload.new as RetroRow)) pollControl.current?.checkRetro();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "action_items",
          filter: `retro_id=eq.${retroId}`,
        },
        (payload) => {
          noteEvent("action_items", payload);
          if (payload.eventType === "INSERT")
            addActionItem(payload.new as ActionItemRow);
          if (payload.eventType === "UPDATE")
            updateActionItem(payload.new as ActionItemRow);
          if (payload.eventType === "DELETE")
            removeActionItem((payload.old as Partial<ActionItemRow>).id!);
        },
      )
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        const typing = readTyping(payload);
        if (typing) showDraft(typing.id, typing.draft);
      })
      .on("broadcast", { event: "card_sync" }, ({ payload }) => {
        const { action, card: announcedCard, cardId, oldId, draft_id } = (payload ?? {}) as {
          action: "insert" | "update" | "delete" | "replace";
          card?: Partial<CardRow>;
          cardId?: string;
          oldId?: string;
          draft_id?: string;
        };
        const card = announcedCard && placeholderFor(announcedCard, retroId);
        // Broadcasts carry no content and prove nothing about the database:
        // they add placeholders and hide deletions until a snapshot decides.
        // "update" adds nothing a known card lacks; "replace" comes from
        // clients that still swap a temporary id for the saved one.
        if (action === "insert" && card) {
          applyBroadcastCard(card);
          // The card takes the place of the typing indicator for its text. Older
          // tabs name the writer instead.
          const draft = draft_id ?? announcedCard?.author_id;
          if (typeof draft === "string") showDraft(draft, null);
        }
        if (action === "update" && card) applyBroadcastCard(card);
        if (action === "delete" && cardId) applyBroadcastCardDelete(cardId);
        if (action === "replace" && oldId && card)
          applyBroadcastCardReplace(oldId, card);
      })
      // Nothing about votes: they are secret until voting ends. What pages from before
      // that still send ("vote_sync") is not listened to.
      .on("broadcast", { event: "discussion_card" }, ({ payload }) => {
        const { card_id } = (payload ?? {}) as { card_id?: unknown };
        const { cards, retro } = useRetroStore.getState();
        if (card_id !== null && !cards.some((c) => c.id === card_id)) return;
        setLocalDiscussionCard(card_id as string | null);
        // Normally the row follows at once, or is here already.
        clearTimeout(discussionTimer);
        if (retro?.current_discussion_card_id === card_id) return;
        discussionTimer = setTimeout(() => pollControl.current?.checkRetro(), DISCUSSION_CONFIRM_MS);
      })
      .on("broadcast", { event: "card_reveal" }, ({ payload }) => {
        const { card_id } = (payload ?? {}) as { card_id?: unknown };
        // Whether it is revealed, and by whom, is for the database to say.
        if (typeof card_id !== "string" || isRevealed(card_id)) return;
        if (Date.now() - (noticedAt.get(card_id) ?? -Infinity) < REVEAL_NOTICE_MS) return;
        noticedAt.set(card_id, Date.now());
        void askForCard(card_id, "reveal");
      })
      .on("broadcast", { event: ENGAGEMENT_EVENT }, ({ payload }) => playful.receive(payload))
      .on("presence", { event: "join" }, ({ newPresences }) => {
        (newPresences as PresenceEntry[]).forEach((p) => {
          const typing = readTyping(p);
          if (typing?.draft) showDraft(typing.id, typing.draft);
        });
      })
      .on("presence", { event: "leave" }, ({ leftPresences }) => {
        (leftPresences as PresenceEntry[]).forEach((p) => {
          if (typeof p.user_id === "string") showDraft(p.user_id, null);
        });
      })
      // Follows every list and every change, after its joins and leaves.
      .on("presence", { event: "sync" }, () => {
        listed = true;
        updatePresence();
      })
      .subscribe(async (status) => {
        if (!active || current !== channel) return;
        if (status === "SUBSCRIBED") {
          // Events sent before (or while the channel was down) never reach
          // this client: the poll catches up at once on every (re)join.
          connection.current = { status: "subscribed", joins: connection.current.joins + 1 };
          pollControl.current?.subscribed();
          if (userId) await track();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          connection.current = { ...connection.current, status: "disconnected" };
          listed = false;
          updatePresence();
          pollControl.current?.inputsChanged();
          if (status === "CLOSED") {
            clearTimeout(reopenTimer);
            reopenTimer = setTimeout(open, REOPEN_MS);
          }
        }
      });
    // Always the private channel: whoever is refused has the poll, and what the
    // database lets them read.
    const open = () => {
      channel = privateRetroChannel(supabase, retroId);
      setRealtimeChannel(channel);
      listen(channel);
    };
    open();

    return () => {
      active = false;
      clearTimeout(reopenTimer);
      clearTimeout(discussionTimer);
      unsubscribeClaim();
      claim.stop();
      window.removeEventListener("online", updatePresence);
      window.removeEventListener("offline", updatePresence);
      clearTimeout(trackTimer);
      leaving.forEach((t) => clearTimeout(t));
      draftTimers.forEach((t) => clearTimeout(t));
      supabase.removeChannel(channel);
      setRealtimeChannel(null);
      playful.stop();
      engagement.current = null;
      reset();
    };
  }, [retroId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lets the server tell whether this user is still in the session. Closing the
  // page drops the heartbeat at once, so a handover need not wait for it to expire.
  useEffect(() => {
    if (!userId) return;
    // A new beat replaces any retries still pending from the last one.
    let cancelRetries: (() => void) | null = null;
    const beat = () => {
      cancelRetries?.();
      cancelRetries = sendHeartbeat(() =>
        supabase.rpc("touch_participant", { p_retro_id: retroId }),
      );
    };
    const markAway = (tabs: number | null) => {
      // The heartbeat is one per user: another tab of theirs may still need it.
      // Unless this is known to be the last one, it is left to expire.
      if (tabs !== 1) return;
      navigator.sendBeacon(`/api/retro/${retroId}/away`);
    };
    clearTimeout(pendingAway.get(retroId));
    pendingAway.delete(retroId);
    beat();
    const followUps = FOLLOW_UP_BEATS_MS.map((ms) => setTimeout(beat, ms));
    const interval = setInterval(beat, HEARTBEAT_MS);
    const onPageHide = () => markAway(ownTabs.current);
    // Capture: the Realtime client hangs up on this event too, after which the
    // number of tabs is no longer known.
    window.addEventListener("pagehide", onPageHide, { capture: true });
    // Coming back from the back/forward cache.
    window.addEventListener("pageshow", beat);
    return () => {
      clearInterval(interval);
      followUps.forEach((t) => clearTimeout(t));
      cancelRetries?.();
      window.removeEventListener("pagehide", onPageHide, { capture: true });
      const tabs = ownTabs.current;
      window.removeEventListener("pageshow", beat);
      pendingAway.set(
        retroId,
        setTimeout(() => {
          pendingAway.delete(retroId);
          markAway(tabs);
        }, AWAY_DELAY_MS),
      );
    };
  }, [retroId, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Safety-net poll: recovers what realtime missed (INSERT/UPDATE/DELETE), on
  // the adaptive schedule of poll-schedule.ts. One poll at a time; answers
  // from an abandoned or unmounted poll are dropped.
  useEffect(() => {
    let cancelled = false;
    let generation = 0;
    let inFlight: { lastProgress: number; controller: AbortController } | null = null;
    // The server-rendered snapshot counts as a fresh reconciliation.
    let lastFullAt = Date.now();
    let lastCardsAt = lastFullAt;
    let lastCardsStartedAt = lastFullAt;
    let lastRetroAt = lastFullAt;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    // Immediate full reconciliations asked for (coalesced into one).
    let fullWanted = false;
    let wantedCatchUp = false;
    let triggerQueued = false;
    let accessLostAt = -Infinity;
    // Drift: changes realtime should have delivered.
    let driftUntil = 0;
    let driftTimer: ReturnType<typeof setTimeout> | null = null;
    // The last event realtime delivered for each row: when, and what it said.
    const lastEvent = new Map<string, { at: number; row: object | null }>();
    const suspects = new Map<string, number>();

    const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
    const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
    const mode = () => {
      const { retro } = useRetroStore.getState();
      return pollMode({
        online: online(),
        visible: visible(),
        subscribed: connection.current.status === "subscribed",
        driftUntil,
        now: Date.now(),
        phase: retro?.phase,
        archived: !!retro?.archived_at,
      });
    };
    // A placeholder's grace ending calls for a reconciliation, unless one has
    // started since (one that could not remove it waits for the regular one).
    // While people write, no row confirms the cards of others, so this happens
    // all the time: it then reads the cards only.
    const placeholderDueAt = () => {
      const due = Object.values(useRetroStore.getState().cardSync.placeholders).map(
        (p) => p.at + BROADCAST_GRACE_MS,
      );
      const first = due.length ? Math.min(...due) : null;
      return first !== null && first > lastCardsStartedAt ? first : null;
    };
    // The texts open with the phase, and the phase change reads them at once. If
    // that read fails, nobody should look at empty cards until the regular one.
    const textsMissing = () => {
      const { cards, cardSync, retro } = useRetroStore.getState();
      return textsAreOpen(retro?.phase) && cards.some((c) => !c.content && !cardSync.placeholders[c.id]);
    };
    // The same for the votes, which open when voting ends.
    const votesMissing = () => {
      const { retro, votesComplete } = useRetroStore.getState();
      return votesAreCounted(retro?.phase) && !votesComplete;
    };
    let voteReadsFailed = 0;
    let lastVotesAt = 0;
    const votesDueAt = () => {
      if (!votesMissing()) voteReadsFailed = 0;
      return voteReadsFailed > 0 && voteReadsFailed <= MAX_TEXT_RETRIES
        ? lastVotesAt + TEXT_RETRY_MS * 2 ** (voteReadsFailed - 1)
        : null;
    };
    /** Reads in a row after which texts were still missing; the first is the one that should have brought them. */
    let textReadsFailed = 0;
    /** When the cards alone are to be read, if that is before the next poll. */
    const cardsDueAt = () => {
      if (!textsAreOpen(useRetroStore.getState().retro?.phase)) return placeholderDueAt();
      if (!textsMissing()) textReadsFailed = 0;
      else if (textReadsFailed <= MAX_TEXT_RETRIES)
        return lastCardsAt + TEXT_RETRY_MS * 2 ** Math.max(textReadsFailed - 1, 0);
      return null;
    };

    // Reads every card of the retro, in id order (a keyset cursor, so pages
    // never shift), page by page. The result is complete only when nothing
    // suggests a row was missed:
    // - every page answers, with a row count or consistently without one;
    // - each page's count (rows left after the cursor) equals the previous
    //   count minus the rows read, i.e. nothing changed behind the cursor;
    // - the reads end at the count, or at an empty page when there is none;
    // - for more than one page with counts, a final count of the whole retro
    //   still equals the rows read (catches rows added or removed in pages
    //   already read).
    // Anything else is incomplete: its rows are applied, nothing is removed.
    const readCards = async (
      live: () => boolean,
      signal: AbortSignal,
      progress: () => void,
    ) => {
      const rows: CardRow[] = [];
      const incomplete = () => ({ rows, complete: false });
      let after: string | null = null;
      let counted: boolean | null = null;
      let expected: number | null = null;
      let pages = 0;
      for (; pages < MAX_CARD_PAGES; pages++) {
        const { data, error, count } = await readThemedCards((name) => {
          let query = supabase.rpc(name, { p_retro_id: retroId }, { get: true, count: "exact" });
          if (after) query = query.gt("id", after);
          return query
            .order("id", { ascending: true })
            .limit(CARD_PAGE_SIZE)
            .abortSignal(signal);
        });
        if (!live()) return null;
        progress();
        if (error || !Array.isArray(data)) return incomplete();
        const hasCount = typeof count === "number";
        if (counted === null) counted = hasCount;
        if (counted !== hasCount) return incomplete();
        rows.push(...(data as CardRow[]));
        if (hasCount) {
          if (count < data.length || (expected !== null && count !== expected))
            return incomplete();
          if (data.length === count) break;
          if (data.length === 0) return incomplete(); // rows promised, none sent
          expected = count - data.length;
        } else if (data.length === 0) {
          break; // without counts, an empty page after the cursor is the end
        }
        after = data[data.length - 1].id;
      }
      if (pages >= MAX_CARD_PAGES) return incomplete();
      // One page held everything; or the server gives no counts at all, and a
      // keyset read that ends cleanly still lists every row that existed
      // before it started, which is what removals rely on.
      if (pages === 0 || !counted) return { rows, complete: true };
      const { count: total, error } = await supabase
        .rpc("board_cards", { p_retro_id: retroId }, { head: true, count: "exact" })
        .abortSignal(signal);
      if (!live()) return null;
      progress();
      if (error || typeof total !== "number" || total !== rows.length)
        return incomplete();
      return { rows, complete: true };
    };

    // What a reconciliation changed in the store: each row involved and what
    // it is now (null once removed).
    type Change = { key: string; now: object | null };
    const diff = <T extends { id: string }>(
      table: string,
      before: T[],
      after: T[],
      changes: Change[],
      ignore: string[] = [],
    ) => {
      if (before === after) return;
      const prev = new Map(before.map((r) => [r.id, r]));
      const strip = (r: T) => {
        const copy: Record<string, unknown> = { ...r };
        ignore.forEach((k) => delete copy[k]);
        return copy;
      };
      after.forEach((r) => {
        const old = prev.get(r.id);
        if (!old || (old !== r && !sameData(strip(old), strip(r))))
          changes.push({ key: `${table}:${r.id}`, now: r });
        prev.delete(r.id);
      });
      prev.forEach((_, id) => changes.push({ key: `${table}:${id}`, now: null }));
    };

    // The rocket's step comes with the row (089): a column that is worked out for whoever
    // asks. Not once this database turns out not to have it.
    let stepKnown = true;
    const syncRetro = async (
      live: () => boolean,
      signal: AbortSignal,
      progress: () => void,
      changes: Change[],
    ) => {
      // A newer realtime or local change to the row wins over this read.
      const version = useRetroStore.getState().beginRetroSnapshot();
      const withStep = stepKnown && !!engagement.current?.wantsStep();
      const ask = (columns: string) => supabase
        .from("retros")
        .select(columns as "*")
        .eq("id", retroId)
        .abortSignal(signal)
        .single();
      let { data, error } = await ask(withStep ? "*, build_step" : "*");
      if (withStep && error && NOT_OFFERED.includes(error.code)) {
        stepKnown = false;
        if (live()) ({ data, error } = await ask("*"));
      }
      if (!live()) return false;
      progress();
      const before = useRetroStore.getState().retro;
      if (data) {
        const { build_step: step, ...retro } = data as RetroRow & { build_step?: unknown };
        useRetroStore.getState().applyRetroSnapshot(retro, version);
        if (withStep && step !== undefined) engagement.current?.takeStep(step);
      }
      const after = useRetroStore.getState().retro;
      if (after !== before) changes.push({ key: "retros", now: after });
      return true;
    };

    // Whether realtime delivers what a read changed about a card. It delivers
    // nothing about the cards of others while people write (they are all written
    // then), and never says who the author is; the texts open with the phase.
    const realtimeTells = (old: CardRow | undefined, now: CardRow) => {
      if (now.author_id === userId) return true;
      if (!old || !textsAreOpen(useRetroStore.getState().retro?.phase)) return false;
      return (
        old.group_id !== now.group_id ||
        old.column_name !== now.column_name ||
        old.author_revealed !== now.author_revealed ||
        (!!old.content && old.content !== now.content)
      );
    };

    const syncCards = async (
      live: () => boolean,
      signal: AbortSignal,
      progress: () => void,
      changes: Change[],
    ) => {
      // Cards — reconciled against a snapshot requested now, so nothing that
      // changes while it is read can be undone by it (see card-sync.ts).
      const handle = useRetroStore.getState().beginCardSnapshot();
      const cardSnapshot = await readCards(live, signal, progress);
      if (!live()) return false;
      if (
        cardSnapshot &&
        (cardSnapshot.rows.length > 0 || cardSnapshot.complete)
      ) {
        const known = new Map(useRetroStore.getState().cards.map((c) => [c.id, c]));
        const { added, removed, updated } = useRetroStore
          .getState()
          .applyCardSnapshot(cardSnapshot.rows, { ...handle, complete: cardSnapshot.complete });
        const cards = new Map(useRetroStore.getState().cards.map((c) => [c.id, c]));
        [...added, ...updated].forEach((id) => {
          const now = cards.get(id);
          if (now && realtimeTells(known.get(id), now)) changes.push({ key: `retro_cards:${id}`, now });
        });
        removed.forEach((id) => changes.push({ key: `retro_cards:${id}`, now: null }));
      }
      return true;
    };

    // Votes — add missing, remove phantom (missed INSERT/DELETE events), but
    // nothing that changed while they were read.
    const syncVotes = async (
      live: () => boolean,
      signal: AbortSignal,
      progress: () => void,
      changes: Change[],
    ) => {
      const votesReadAt = Date.now();
      const { data: serverVotes } = await supabase
        .from("retro_votes")
        .select("*")
        .eq("retro_id", retroId)
        .abortSignal(signal);
      if (!live()) return false;
      progress();
      if (serverVotes) {
        const { votes: currentVotes, votesComplete } = useRetroStore.getState();
        useRetroStore.getState().applyVoteSnapshot(serverVotes as VoteRow[], votesReadAt);
        // Realtime does not deliver the votes that open with the end of voting.
        if (votesComplete || !votesAreCounted(useRetroStore.getState().retro?.phase))
          diff("retro_votes", currentVotes, useRetroStore.getState().votes, changes);
      }
      return true;
    };

    const syncMissedEvents = async (
      live: () => boolean,
      signal: AbortSignal,
      progress: () => void,
      changes: Change[],
    ) => {
      // Voting has just ended: everybody waits for the totals.
      const votesFirst = votesMissing();
      if (votesFirst && !(await syncVotes(live, signal, progress, changes))) return;

      // Retro row — single, safe to overwrite
      if (!(await syncRetro(live, signal, progress, changes))) return;

      // Participants — joins between the SSR snapshot and the channel subscribing
      // never produce an event for this client, so the list has to converge here.
      const eventsBefore = participantEvents.current.count;
      const { data: serverParticipants } = await supabase
        .from("retro_participants")
        .select("*, users(*)")
        .eq("retro_id", retroId)
        .abortSignal(signal);
      if (!live()) return;
      progress();
      // Without a row of their own the user was removed or is signed out, and the other
      // lists would come back empty. Only a closed retro is also open to members of the
      // team who did not take part; for everybody else its list is empty too.
      const { retro: shownRetro } = useRetroStore.getState();
      const onlyLooking = !!shownRetro && isClosed(shownRetro) && !!serverParticipants?.length;
      if (serverParticipants && userId && !onlyLooking && !serverParticipants.some((p) => p.user_id === userId)) {
        if (Date.now() - accessLostAt >= ACCESS_LOST_MS) {
          accessLostAt = Date.now();
          accessLost.current?.();
        }
        return;
      }
      if (serverParticipants) {
        const { participants: current } = useRetroStore.getState();
        // Reported by realtime while this list was read: the event is newer.
        const newer = (id: string) => (participantEvents.current.last.get(id) ?? 0) > eventsBefore;
        const currentById = new Map(current.map((p) => [p.id, p]));
        const serverIds = new Set(serverParticipants.map((p) => p.id));
        serverParticipants.forEach((p) => {
          if (newer(p.id)) return;
          const existing = currentById.get(p.id);
          const row = {
            ...(p as ParticipantRow & { users: unknown }),
            online: existing?.online ?? isOnline.current(p.user_id),
          };
          if (existing) updateParticipant(row);
          else addParticipant(row);
        });
        current.forEach((p) => {
          if (!serverIds.has(p.id) && !newer(p.id)) removeParticipant(p.id);
        });
        // Online status comes from presence, not from the database.
        diff("retro_participants", current, useRetroStore.getState().participants, changes, ["online"]);
      }

      // Early: when writing ends, everybody waits for the texts.
      if (!(await syncCards(live, signal, progress, changes))) return;

      // Groups — most critical, postgres_changes historically unreliable on this table
      const { data: serverGroups } = await supabase
        .from("retro_groups")
        .select("*")
        .eq("retro_id", retroId)
        .abortSignal(signal);
      if (!live()) return;
      progress();
      if (serverGroups) {
        const currentGroups = useRetroStore.getState().groups;
        const storeIds = new Set(currentGroups.map((g) => g.id));
        const serverIds = new Set(serverGroups.map((g) => g.id));
        serverGroups.forEach((g) => {
          if (!storeIds.has(g.id)) addGroup(g as GroupRow);
          else updateGroup(g as GroupRow);
        });
        currentGroups.forEach((g) => {
          if (!serverIds.has(g.id)) removeGroup(g.id);
        });
        diff("retro_groups", currentGroups, useRetroStore.getState().groups, changes);
      }

      if (!votesFirst && !(await syncVotes(live, signal, progress, changes))) return;

      // Action items — sync across all participants in discuss phase
      const { data: serverActionItems } = await supabase
        .from("action_items")
        .select("*")
        .eq("retro_id", retroId)
        .abortSignal(signal);
      if (!live()) return;
      progress();
      if (serverActionItems) {
        const currentItems = useRetroStore.getState().actionItems;
        const storeIds = new Set(currentItems.map((i) => i.id));
        const serverIds = new Set(serverActionItems.map((i) => i.id));
        serverActionItems.forEach((i) => {
          if (!storeIds.has(i.id)) addActionItem(i as ActionItemRow);
          else updateActionItem(i as ActionItemRow);
        });
        currentItems.forEach((i) => {
          if (!serverIds.has(i.id)) removeActionItem(i.id);
        });
        diff("action_items", currentItems, useRetroStore.getState().actionItems, changes);
      }
    };

    // ---- drift: a change found by a reconciliation counts as missed by
    // realtime unless realtime accounts for it:
    // - an event for that row arrived during the reconciliation, or arrives
    //   within DRIFT_CONFIRM_MS after it (realtime was merely concurrent or
    //   late); or
    // - the last event delivered for that row says exactly what the row is now
    //   (the reconciliation restored a value realtime had delivered, e.g. after
    //   an older read briefly reverted it).
    // An earlier event of another kind or with other values does not count: it
    // cannot explain a later, different change.
    const armDriftCheck = () => {
      if (driftTimer || suspects.size === 0) return;
      const first = Math.min(...suspects.values());
      driftTimer = setTimeout(() => {
        driftTimer = null;
        if (cancelled) return;
        const now = Date.now();
        if ([...suspects.values()].some((deadline) => deadline <= now)) {
          suspects.clear();
          driftUntil = now + DRIFT_WINDOW_MS;
          schedule();
        } else armDriftCheck();
      }, Math.max(0, first - Date.now()));
    };
    // Fields the store keeps from elsewhere: presence, the local discussion guard.
    const LOCAL_FIELDS = ["online", "current_discussion_card_id"];
    const delivered = (event: object | null, now: object | null) => {
      if (event === null || now === null) return event === now;
      const values = now as Record<string, unknown>;
      return Object.entries(event).every(
        ([k, v]) => LOCAL_FIELDS.includes(k) || sameData(v, values[k]),
      );
    };
    const suspect = (changes: Change[], startedAt: number) => {
      const deadline = Date.now() + DRIFT_CONFIRM_MS;
      changes.forEach(({ key, now }) => {
        const event = lastEvent.get(key);
        if (event && (event.at >= startedAt || delivered(event.row, now))) return;
        suspects.set(key, deadline);
      });
      armDriftCheck();
    };
    const noteEvent = (key: string, row: object | null) => {
      const now = Date.now();
      lastEvent.set(key, { at: now, row });
      suspects.delete(key);
      if (lastEvent.size > MAX_EVENT_KEYS)
        lastEvent.forEach((e, k) => {
          if (now - e.at > DRIFT_WINDOW_MS) lastEvent.delete(k);
        });
    };

    // ---- scheduling
    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const schedule = () => {
      clearTimer();
      if (cancelled || inFlight) return; // rescheduled when the poll ends
      const cardsAt = cardsDueAt();
      const now = Date.now();
      const next: { at: number; scope: PollScope | "cards" | "votes" } | null = nextPoll({
        mode: mode(),
        now,
        lastFullAt,
        lastRetroAt,
        placeholderDueAt: cardsAt === null ? placeholderDueAt() : null,
      });
      if (!next) return; // offline: the online event resumes it
      if (cardsAt !== null && cardsAt < next.at && visible()) {
        next.at = Math.max(cardsAt, now);
        next.scope = "cards";
      }
      const votesAt = votesDueAt();
      if (votesAt !== null && votesAt < next.at && visible()) {
        next.at = Math.max(votesAt, now);
        next.scope = "votes";
      }
      timer = setTimeout(() => {
        timer = null;
        void run(next.scope, false);
      }, next.at - now);
    };

    // Abandons a poll that has had no answer for POLL_STALL_MS and starts over.
    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      if (!inFlight) return;
      watchdog = setTimeout(() => {
        watchdog = null;
        if (cancelled || !inFlight) return;
        if (Date.now() - inFlight.lastProgress < POLL_STALL_MS) return armWatchdog();
        inFlight.controller.abort();
        generation++; // its answers are ignored from now on
        inFlight = null;
        void run("full", false);
      }, Math.max(0, inFlight.lastProgress + POLL_STALL_MS - Date.now()));
    };

    // catchUp: right after (re)joining, a return to the foreground or to the
    // network: changes it finds are expected, not drift.
    const run = async (scope: PollScope | "cards" | "votes", catchUp: boolean) => {
      if (cancelled) return;
      if (inFlight) {
        if (scope === "full") {
          fullWanted = true;
          wantedCatchUp ||= catchUp;
        }
        return;
      }
      clearTimer();
      if (!online()) return; // suspended; the online event catches up
      const gen = ++generation;
      const controller = new AbortController();
      const startedAt = Date.now();
      const current = { lastProgress: startedAt, controller };
      inFlight = current;
      armWatchdog();
      const withCards = scope === "full" || scope === "cards";
      const withVotes = scope === "full" || scope === "votes";
      if (withCards) lastCardsStartedAt = startedAt;
      const live = () => !cancelled && gen === generation;
      const progress = () => {
        current.lastProgress = Date.now();
      };
      const joins = connection.current.joins;
      if (scope === "full") engagement.current?.check(catchUp, connection.current.status === "subscribed");
      const detect = !catchUp && connection.current.status === "subscribed";
      const changes: Change[] = [];
      try {
        if (scope === "full") await syncMissedEvents(live, controller.signal, progress, changes);
        else if (scope === "cards") await syncCards(live, controller.signal, progress, changes);
        else if (scope === "votes") await syncVotes(live, controller.signal, progress, changes);
        else await syncRetro(live, controller.signal, progress, changes);
      } catch {
        // A failed poll changes nothing; the next one starts from scratch.
      } finally {
        if (gen === generation) {
          inFlight = null;
          if (watchdog) clearTimeout(watchdog);
          watchdog = null;
          const now = Date.now();
          if (scope === "full") lastFullAt = now;
          if (scope === "full" || scope === "retro") lastRetroAt = now;
          if (withCards) {
            lastCardsAt = now;
            if (textsMissing()) textReadsFailed++;
          }
          if (withVotes) {
            lastVotesAt = now;
            if (votesMissing()) voteReadsFailed++;
          }
          const stillJoined =
            connection.current.status === "subscribed" && connection.current.joins === joins;
          if (live() && detect && stillJoined && changes.length) suspect(changes, startedAt);
        }
        if (live()) {
          if (fullWanted) {
            const c = wantedCatchUp;
            fullWanted = false;
            wantedCatchUp = false;
            void run("full", c);
          } else schedule();
        }
      }
    };

    // An immediate full reconciliation. Requests made together, or while a
    // poll runs, collapse into one.
    const trigger = (catchUp: boolean) => {
      if (cancelled) return;
      fullWanted = true;
      wantedCatchUp ||= catchUp;
      if (inFlight || triggerQueued) return;
      triggerQueued = true;
      queueMicrotask(() => {
        triggerQueued = false;
        if (cancelled || inFlight || !fullWanted) return;
        const c = wantedCatchUp;
        fullWanted = false;
        wantedCatchUp = false;
        void run("full", c);
      });
    };

    pollControl.current = {
      checkRetro: () => (inFlight ? trigger(false) : void run("retro", false)),
      checkAccess: () => trigger(false),
      subscribed: () => {
        suspects.clear(); // whatever was missed meanwhile is expected now
        trigger(true);
      },
      inputsChanged: schedule,
      noteEvent,
    };
    const onVisibility = () => (visible() ? trigger(true) : schedule());
    const onOnline = () => trigger(true);
    // Going offline stops everything: the running poll is aborted and its
    // answers ignored, queued work dropped. Coming back online catches up once.
    const onOffline = () => {
      if (inFlight) {
        inFlight.controller.abort();
        generation++;
        inFlight = null;
      }
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      fullWanted = false;
      wantedCatchUp = false;
      schedule(); // offline: nothing is scheduled
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    // Phase transitions (either direction) reconcile at once; the summary
    // phase, archiving and placeholders change the schedule.
    const unsubscribe = useRetroStore.subscribe((state, prev) => {
      const before = prev.retro;
      const after = state.retro;
      if (before && after && before.id === after.id && before.phase !== after.phase) trigger(false);
      else if (
        before?.archived_at !== after?.archived_at ||
        state.cardSync.placeholders !== prev.cardSync.placeholders
      )
        schedule();
    });

    // The channel may have subscribed before this effect ran.
    if (connection.current.status === "subscribed") trigger(true);
    schedule();

    return () => {
      cancelled = true;
      clearTimer();
      if (watchdog) clearTimeout(watchdog);
      if (driftTimer) clearTimeout(driftTimer);
      inFlight?.controller.abort();
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      pollControl.current = null;
    };
  }, [retroId]); // eslint-disable-line react-hooks/exhaustive-deps
}
