// A retro can be in the same phase more than once. phase_started_at tells the
// visits apart. None of this assumes an order of the phases themselves.

import type { Phase } from "@/lib/phases";

type Start = string | null | undefined;

/** One stay of one retro in one phase. */
export type Visit = { id: string; phase: Phase; phase_started_at?: string | null };

export const sameStart = (a: Start, b: Start) =>
  a && b ? Date.parse(a) === Date.parse(b) : (a ?? null) === (b ?? null);

export const sameVisit = (a: Visit, b: Visit) =>
  a.id === b.id && a.phase === b.phase && sameStart(a.phase_started_at, b.phase_started_at);

/**
 * Whether a row belongs to an earlier visit than the one on screen. A row
 * without the field says nothing about it. No start (the lobby) comes before
 * any start. Equal starts are the same visit: timer, moderator and discussion
 * card change without a new one, so such rows are never late.
 */
export function startedEarlier(incoming: Start, current: Start): boolean {
  if (incoming === undefined || !current) return false;
  return incoming === null || Date.parse(incoming) < Date.parse(current);
}

const MAX_CLOCK_SKEW_MS = 60_000;

/**
 * The start of the visit after `previous`. The servers' clocks differ a little,
 * and a visit must not seem to start before the one it follows. A start far in
 * the future is a mistake and is not carried on.
 */
export function nextStart(previous: Start, now = Date.now()): string {
  const before = previous ? Date.parse(previous) : NaN;
  const skewed = before >= now && before - now <= MAX_CLOCK_SKEW_MS;
  return new Date(skewed ? before + 1 : now).toISOString();
}
