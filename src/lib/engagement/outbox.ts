// What the playful parts tell the others, at a pace that the number of people sets.
//
// A broadcast counts once for being sent and once for everybody who gets it, so
// with 20 people each one costs 20. If twenty people answered a poll and each page
// said so at once, that would be 400 within a second. Instead:
// - what waits is one message: that a poll or a card changed is said once, live
//   reactions go together;
// - every page hears the others, and waits until it has been quiet for as long as
//   the last message was "worth" (BUDGET_PER_SECOND);
// - what somebody else has said meanwhile is not said again: whoever heard it reads
//   the database after that, and finds one's own choice there too.
// A message has no numbers, and nothing depends on it (sync.ts).

import type { EngagementMessage } from "./sync";

/** Realtime messages per second for the playful parts of one retro. Supabase's Free plan has 100 for the whole project. */
export const BUDGET_PER_SECOND = 20;
/** Quick clicks always go out together. */
export const TOGETHER_MS = 300;
/** Pages that want to speak at the same moment choose one within this many turns. */
export const TURNS = 3;
/** And within this many once it is clear that several have something to say: fewer of them speak together. */
export const TURNS_IN_A_CROWD = 6;
/** A live reaction belongs to its moment. After this it is not sent any more. */
export const LIVE_STALE_MS = 6_000;
/** More are not sent in one message, and not believed from one. */
export const MAX_TOGETHER = 12;
export const MAX_LIVE_TOGETHER = 3;

/** How long one message keeps the channel busy when `people` are there. */
export const turnMs = (people: number) => (1_000 * Math.max(1, people)) / BUDGET_PER_SECOND;

type Waiting = { message: EngagementMessage; at: number };

const keyOf = (m: EngagementMessage) => (m.kind === "card" ? `card:${m.card_id}` : m.kind);

/** Whoever heard this reads what `mine` is about as well. */
const covers = (said: EngagementMessage, mine: EngagementMessage) =>
  said.kind !== "live" && (keyOf(said) === keyOf(mine) || (said.kind === "polls" && mine.kind === "answers"));

export function createOutbox(
  send: (messages: EngagementMessage[]) => boolean,
  people: () => number,
  random: () => number = Math.random,
) {
  const waiting = new Map<string, Waiting>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let quietFrom = 0;
  let crowd = false;

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const plan = () => {
    if (timer || !waiting.size) return;
    const turn = turnMs(people());
    const wait = Math.max(TOGETHER_MS, quietFrom - Date.now()) + random() * (crowd ? TURNS_IN_A_CROWD : TURNS) * turn;
    timer = setTimeout(() => {
      timer = null;
      if (Date.now() < quietFrom) {
        crowd = true; // somebody was faster
        return plan();
      }
      flush();
    }, wait);
  };
  const flush = () => {
    stop();
    const now = Date.now();
    waiting.forEach((w, key) => { if (w.message.kind === "live" && now - w.at > LIVE_STALE_MS) waiting.delete(key); });
    const keys = [...waiting.keys()].slice(0, MAX_TOGETHER);
    if (!keys.length) return;
    const messages = keys.map((k) => waiting.get(k)!.message);
    keys.forEach((k) => waiting.delete(k));
    if (send(messages)) quietFrom = now + turnMs(people());
    // Without a channel nobody is told, and nothing is kept for later.
    else waiting.clear();
    if (!waiting.size) crowd = false;
    plan();
  };

  return {
    add(message: EngagementMessage) {
      const key = keyOf(message);
      const before = waiting.get(key);
      if (message.kind === "live" && before?.message.kind === "live") {
        before.message.reactions = [...before.message.reactions, ...message.reactions].slice(-MAX_LIVE_TOGETHER);
        before.at = Date.now();
      } else if (!before) {
        waiting.set(key, { message, at: Date.now() });
      }
      // A poll was started or closed: rare, by one person, and everybody waits for it.
      if (message.kind === "polls") flush();
      else plan();
    },
    /** The others have said this. */
    heard(messages: EngagementMessage[]) {
      quietFrom = Math.max(quietFrom, Date.now() + turnMs(people()));
      messages.forEach((said) => waiting.forEach((mine, key) => { if (covers(said, mine.message)) waiting.delete(key); }));
      if (!waiting.size) {
        stop();
        crowd = false;
      }
    },
    clear() {
      stop();
      waiting.clear();
      quietFrom = 0;
      crowd = false;
    },
  };
}
