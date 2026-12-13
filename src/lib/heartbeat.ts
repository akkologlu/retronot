// Server-side heartbeat for claim_moderator, which treats a moderator as gone
// once their last beat is older than 90s (migration 058).
export const HEARTBEAT_MS = 20_000;

// Waits between retries of one failed heartbeat. They add up to 17s, so the
// retries end before the next regular beat takes over.
export const HEARTBEAT_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

/**
 * Sends one heartbeat and retries it a few times if it fails. Without the
 * retries, one lost request at the wrong moment, such as just after joining,
 * leaves the server counting the user as gone until the next beat, and a
 * moderator could lose the role in that gap.
 *
 * `send` resolves with `{ error }` the way Supabase calls do; a rejection
 * counts as a failure too. Returns a function that stops any pending retry.
 */
export function sendHeartbeat(
  send: () => PromiseLike<{ error: unknown }>,
  delays: readonly number[] = HEARTBEAT_RETRY_DELAYS_MS,
): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const attempt = (failures: number) => {
    Promise.resolve()
      .then(send)
      .then(({ error }) => {
        if (error) throw error;
      })
      .catch(() => {
        if (cancelled || failures >= delays.length) return;
        timer = setTimeout(() => attempt(failures + 1), delays[failures]);
      });
  };

  attempt(0);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
