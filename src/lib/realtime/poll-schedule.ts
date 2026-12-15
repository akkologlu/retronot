// Adaptive schedule for the realtime hook's safety poll (RN-008). Pure, so
// every mode and transition can be tested without timers.
//
// A full reconciliation reads all six tables; a retro check reads only the
// retro row. Realtime delivers changes as they happen; the poll is the safety
// net for anything it misses, so it can be slower while realtime is healthy.

export const POLL_INTERVALS = {
  /** Healthy, visible: retro row. */
  healthyRetroMs: 10_000,
  /** Healthy, visible: full reconciliation (it includes the retro row). */
  healthyFullMs: 20_000,
  /** Realtime disconnected, or drift detected. */
  degradedFullMs: 5_000,
  /** Tab hidden. */
  hiddenFullMs: 60_000,
  /** Summary phase or archived retro. */
  summaryFullMs: 60_000,
} as const;

/** How long polling stays at the degraded rate after drift is detected. */
export const DRIFT_WINDOW_MS = 120_000;
/**
 * A change found by a reconciliation counts as missed by realtime only if no
 * event for that row arrives within this time (realtime may just be late).
 */
export const DRIFT_CONFIRM_MS = 5_000;

/**
 * In order of precedence:
 * - offline: the browser reports no network; polling is suspended.
 * - hidden: nobody is looking; the return to the foreground syncs at once.
 * - degraded: realtime is not subscribed, or recently missed a change.
 * - summary: summary phase or archived retro; little changes there.
 * - healthy: subscribed and visible.
 */
export type PollMode = "offline" | "hidden" | "degraded" | "summary" | "healthy";
export type PollScope = "full" | "retro";

export interface PollModeInput {
  online: boolean;
  visible: boolean;
  subscribed: boolean;
  driftUntil: number;
  now: number;
  phase: string | null | undefined;
  archived: boolean;
}

export function pollMode(input: PollModeInput): PollMode {
  if (!input.online) return "offline";
  if (!input.visible) return "hidden";
  if (!input.subscribed || input.now < input.driftUntil) return "degraded";
  if (input.phase === "summary" || input.archived) return "summary";
  return "healthy";
}

const FULL_EVERY: Record<Exclude<PollMode, "offline">, number> = {
  hidden: POLL_INTERVALS.hiddenFullMs,
  degraded: POLL_INTERVALS.degradedFullMs,
  summary: POLL_INTERVALS.summaryFullMs,
  healthy: POLL_INTERVALS.healthyFullMs,
};

export interface NextPollInput {
  mode: PollMode;
  now: number;
  /** When the last full reconciliation ended (or the board was loaded). */
  lastFullAt: number;
  /** When the last retro check ended; a full reconciliation counts as one. */
  lastRetroAt: number;
  /**
   * Earliest time a broadcast or unconfirmed card's grace period ends, if
   * any; a full reconciliation then removes or confirms it without waiting
   * for the regular interval. Ignored while hidden.
   */
  placeholderDueAt: number | null;
}

/**
 * The next poll: when, and what to read. Null while offline. A retro check
 * that would fall on or after the next full reconciliation is dropped, since
 * the full one reads the retro row too.
 */
export function nextPoll(input: NextPollInput): { at: number; scope: PollScope } | null {
  if (input.mode === "offline") return null;
  let at = input.lastFullAt + FULL_EVERY[input.mode];
  let scope: PollScope = "full";
  if (input.mode === "healthy") {
    const retroAt = Math.max(input.lastRetroAt, input.lastFullAt) + POLL_INTERVALS.healthyRetroMs;
    if (retroAt < at) {
      at = retroAt;
      scope = "retro";
    }
  }
  if (input.mode !== "hidden" && input.placeholderDueAt !== null && input.placeholderDueAt < at) {
    at = input.placeholderDueAt;
    scope = "full";
  }
  return { at: Math.max(at, input.now), scope };
}
