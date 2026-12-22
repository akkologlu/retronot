import { withTimeout } from "@/lib/with-timeout";

/** Time a departed moderator gets to come back before someone claims the role. */
export const CLAIM_DELAY_MS = 10_000;
/** Refused: the moderator's last heartbeat is younger than 90 s. Asking again sooner is pointless. */
const REFUSED_RETRY_MS = 20_000;
const REFUSED_RETRIES = 5;
/** After a failed request. The last value repeats, so there is at most one request a minute. */
const FAILED_RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
const MAX_RETRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const STILL_ACTIVE = "A moderator is already active";

/**
 * Claims the moderator role once `absentModerator` has named the same absent
 * moderator for CLAIM_DELAY_MS without a break. It answers null whenever there
 * is nothing to claim, or no way to tell; call `update` when that may have
 * changed. One request at a time.
 */
export function createModeratorClaim(
  absentModerator: () => string | null,
  request: () => PromiseLike<{ error?: string } | undefined | void>,
) {
  let target: string | null = null;
  // Tells apart two absences of the same moderator.
  let absence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let dueWhileBusy = false;
  let refused = 0;
  let failed = 0;

  const retarget = (next: string | null) => {
    clearTimeout(timer);
    target = next;
    absence++;
    dueWhileBusy = false;
    refused = failed = 0;
    if (next) timer = setTimeout(claim, CLAIM_DELAY_MS);
  };

  const update = () => {
    const next = absentModerator();
    if (next !== target) retarget(next);
  };

  const claim = async () => {
    const due = absence;
    update();
    // Somebody else's absence, seen only now, starts its own delay.
    if (!target || absence !== due) return;
    if (busy) {
      dueWhileBusy = true; // an earlier absence's request is still out
      return;
    }
    const mine = absence;
    busy = true;
    const error = await withTimeout(Promise.resolve().then(request), REQUEST_TIMEOUT_MS)
      .then((result) => result?.error ?? null, () => "No answer");
    busy = false;
    if (dueWhileBusy) {
      dueWhileBusy = false;
      void claim();
    }
    // Claimed: the changed retro row ends this absence through update().
    if (mine !== absence || !error) return;
    const delay =
      error === STILL_ACTIVE
        ? refused++ < REFUSED_RETRIES ? REFUSED_RETRY_MS : MAX_RETRY_MS
        : FAILED_RETRY_MS[Math.min(failed++, FAILED_RETRY_MS.length - 1)];
    timer = setTimeout(claim, delay);
  };

  return { update, stop: () => retarget(null) };
}
