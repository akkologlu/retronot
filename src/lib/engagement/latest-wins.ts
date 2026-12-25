// Sends choices that replace each other: one request at a time for each thing
// that is chosen, and of what is chosen meanwhile only the last. All of these
// requests say how it should be ("on", "happy"), never "the other way round", so
// one without an answer can be repeated.

import { withWriteTimeout } from "@/lib/store/card-write-queue";

export type Refusal = { message: string; hint?: string | null; code?: string };
type Answer = { data: unknown; error: Refusal | null; status: number };
export type Outcome = { data: unknown } | { error: Refusal } | { noAnswer: true };

export const RETRY_AFTER_MS = 1_500;

async function request(send: () => PromiseLike<Answer>): Promise<Outcome> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { data, error, status } = await withWriteTimeout(send());
      if (!error) return { data };
      if (status !== 0 && status < 500) return { error };
    } catch {
      // No answer: it may have been saved all the same.
    }
    if (attempt === 2) return { noAnswer: true };
    await new Promise((done) => setTimeout(done, RETRY_AFTER_MS));
  }
}

export function createLatestWins() {
  type Lane = { next: (() => Promise<void>) | null };
  const lanes = new Map<string, Lane>();
  return {
    /** `done` is told whether something newer is waiting: then only the data counts, not what to show. */
    send(key: string, send: () => PromiseLike<Answer>, done: (outcome: Outcome, newer: boolean) => void) {
      const existing = lanes.get(key);
      const lane: Lane = existing ?? { next: null };
      lane.next = async () => {
        const outcome = await request(send);
        done(outcome, lane.next !== null);
      };
      if (existing) return;
      lanes.set(key, lane);
      void (async () => {
        while (lane.next) {
          const job = lane.next;
          lane.next = null;
          await job();
        }
        lanes.delete(key);
      })();
    },
  };
}
