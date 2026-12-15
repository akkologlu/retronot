// Serialises this client's writes to the same card: a request is sent only
// after the previous one for that card has been answered, so the server
// applies them in the order the user made them. Different cards have separate
// lanes and never wait for each other. The optimistic change is shown at once;
// only the request waits.
//
// Lanes are keyed by card id alone, not by retro mount, so a write queued
// before a remount still goes out before one made after it. A lane is removed
// as soon as it is empty.

export type CardWriteKind = "edit" | "delete";

// A queued write waits for the one before it. One that never answers would
// block the card for good, so after this long it counts as unanswered
// (ambiguous) and the next write goes out; the next snapshot shows the result.
export const CARD_WRITE_TIMEOUT_MS = 30_000;

export function withWriteTimeout<T>(request: PromiseLike<T>): Promise<T> {
  // Adopt first: anything thenable works, and nothing below can throw before
  // the timer exists, so the timer is always cleared or handled.
  const answer = Promise.resolve(request);
  answer.catch(() => {}); // a failure after the timeout is not unhandled
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Request timed out")),
      CARD_WRITE_TIMEOUT_MS,
    );
  });
  return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
}

export interface CardWriteJob {
  kind: CardWriteKind;
  /** Sends the request and settles it; must not throw. */
  run: () => Promise<void>;
  /** Called instead of run when a newer edit replaces this one before it is sent. */
  supersede?: () => void;
}

interface Lane {
  running: boolean;
  waiting: CardWriteJob[];
}

export function createCardWriteQueue() {
  const lanes = new Map<string, Lane>();

  const pump = async (cardId: string, lane: Lane) => {
    lane.running = true;
    try {
      while (lane.waiting.length > 0) {
        const job = lane.waiting.shift()!;
        try {
          await job.run();
        } catch {
          // A job settles its own errors; a bug in one must not block the lane.
        }
      }
    } finally {
      lane.running = false;
      lanes.delete(cardId);
    }
  };

  return {
    enqueue(cardId: string, job: CardWriteJob) {
      let lane = lanes.get(cardId);
      if (!lane) {
        lane = { running: false, waiting: [] };
        lanes.set(cardId, lane);
      }
      if (job.kind === "edit") {
        // Only the newest text needs sending: edits still waiting (after the
        // last waiting delete) are replaced by this one.
        const lastDelete = lane.waiting.map((j) => j.kind).lastIndexOf("delete");
        lane.waiting = lane.waiting.filter((waiting, i) => {
          if (i <= lastDelete || waiting.kind !== "edit") return true;
          waiting.supersede?.();
          return false;
        });
      }
      lane.waiting.push(job);
      if (!lane.running) void pump(cardId, lane);
    },
    /** Cards with writes queued or in flight. */
    size: () => lanes.size,
  };
}

export const cardWriteQueue = createCardWriteQueue();
