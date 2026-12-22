import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { advancePhase, goToPreviousPhase } from "@/app/actions/retro";
import { sameVisit, type Visit } from "@/lib/phase-visit";
import { useRetroStore } from "@/lib/store/retro-store";
import { createClient } from "@/lib/supabase/client";
import { NoAnswerError, withTimeout } from "@/lib/with-timeout";

export type Direction = "next" | "back";

export const PHASE_MOVE_TIMEOUT_MS = 30_000;
export const PHASE_CHECK_TIMEOUT_MS = 10_000;

const UNCONFIRMED = "Couldn't confirm the phase change. Check your connection.";
const UNCHANGED = "The phase did not change. You can try again.";
const UNCHANGED_YET = "The phase has not changed so far. Your request may still take effect.";
const NO_ANSWER = "The server has not answered the last phase change yet.";

type Answer = { error?: string; success?: boolean; stale?: boolean };

/** Reads the retro as it is now, shows it, and tells whether it has left `visit`. Null: no answer. */
async function hasLeft(visit: Visit): Promise<boolean | null> {
  const store = useRetroStore.getState();
  const version = store.beginRetroSnapshot();
  const controller = new AbortController();
  try {
    const { data: row } = await withTimeout(
      createClient().from("retros").select("*").eq("id", visit.id).abortSignal(controller.signal).single(),
      PHASE_CHECK_TIMEOUT_MS,
    );
    if (!row) return null;
    // Refused by the store when another retro or a newer change is on screen by now.
    store.applyRetroSnapshot(row, version);
    return !sameVisit(row, visit);
  } catch {
    return null;
  } finally {
    controller.abort();
  }
}

const lastRequest = () => useRetroStore.getState().phaseRequest;

/** Sends the move and keeps track of it until it is answered, however long that takes. */
async function send(direction: Direction, visit: Visit): Promise<Answer> {
  const { setPhaseRequest, setUnsettledVisit } = useRetroStore.getState();
  setUnsettledVisit(visit);
  const action: (...args: Parameters<typeof advancePhase>) => Promise<Answer> =
    direction === "next" ? advancePhase : goToPreviousPhase;
  const answer = action(visit.id, visit.phase, visit.phase_started_at);
  const request = { sentAt: Date.now(), overdue: false, ended: answer.then(() => {}, () => {}) };
  const isLast = () => lastRequest()?.ended === request.ended;
  setPhaseRequest(request);
  void request.ended.then(() => { if (isLast()) setPhaseRequest(null); });
  try {
    return await withTimeout(answer, PHASE_MOVE_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof NoAnswerError && isLast()) setPhaseRequest({ ...request, overdue: true });
    throw error;
  }
}

/**
 * One phase move at a time, for the visit on screen. A move is never repeated
 * by itself. Whatever the answer, or without one, the database row decides what
 * happened; until it could be read, the next attempt starts by reading it.
 *
 * Next.js sends server actions one after another. A move behind a request that
 * has no answer would wait in the browser and could go out long after the user
 * gave it up, so it is not sent at all: `overdue` tells that only an answer or
 * a reload helps.
 *
 * `submitted`: a move of this visit was sent and may still take effect, whether
 * it is on its way, waits behind another action or lost its answer.
 */
export function usePhaseMove(retro: Visit) {
  const overdue = useRetroStore((s) => !!s.phaseRequest?.overdue);
  const unsettled = useRetroStore((s) => !!s.unsettledVisit && sameVisit(s.unsettledVisit, retro));
  const [pendingFrom, setPendingFrom] = useState<Visit | null>(null);
  const operation = useRef(0);
  const unchecked = useRef(false);
  const shown = useRef(retro);

  // The visit is over: whoever ended it, the controls belong to the next one.
  if (pendingFrom && !sameVisit(pendingFrom, retro)) setPendingFrom(null);

  useEffect(() => {
    if (!sameVisit(shown.current, retro)) unchecked.current = false;
    shown.current = retro;
  });
  // Answers that arrive after the page was left change nothing here.
  useEffect(() => {
    const operations = operation;
    return () => { operations.current++; };
  }, []);

  const move = async (direction: Direction) => {
    const visit: Visit = { id: retro.id, phase: retro.phase, phase_started_at: retro.phase_started_at };
    const mine = ++operation.current;
    const superseded = () => operation.current !== mine || !sameVisit(shown.current, visit);
    /** True once it is settled that the visit is over. */
    const settled = async () => {
      const left = await hasLeft(visit);
      if (!superseded()) unchecked.current = left === null || !!lastRequest();
      return left;
    };

    setPendingFrom(visit);
    try {
      const earlier = lastRequest();
      if (earlier && !earlier.overdue) {
        const rest = earlier.sentAt + PHASE_MOVE_TIMEOUT_MS - Date.now();
        await withTimeout(earlier.ended, Math.max(0, rest)).catch(() => {});
        if (superseded()) return;
      }
      if (unchecked.current || lastRequest()) {
        const left = await settled();
        if (superseded() || left) return;
        if (left === null || lastRequest()) {
          toast.error(left === null ? UNCONFIRMED : NO_ANSWER);
          return;
        }
      }
      let message: string | undefined;
      let moved = false;
      let answered = false;
      try {
        const result = await send(direction, visit);
        answered = true;
        message = result.error;
        moved = !!result.success && !result.stale;
      } catch {
        // Failed or no answer: it may have worked.
      }
      if (superseded()) return;
      const left = await settled();
      // Moved, but not read yet: realtime or the poll brings the new phase.
      if (superseded() || left || (moved && left === null)) return;
      if (left === null) return void toast.error(message ?? UNCONFIRMED);
      if (answered) useRetroStore.getState().setUnsettledVisit(null);
      else message = lastRequest() ? NO_ANSWER : UNCHANGED_YET;
      toast.error(message ?? UNCHANGED);
    } finally {
      if (!superseded()) setPendingFrom(null);
    }
  };

  const isPending = pendingFrom !== null && sameVisit(pendingFrom, retro);
  return { isPending, overdue, submitted: isPending || overdue || unsettled, move };
}
