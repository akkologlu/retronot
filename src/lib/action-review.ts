import { parseRetroConfig } from "@/lib/schemas";
import type { Database, Json } from "@/types/supabase";

export const DECISIONS = ["done", "carried", "dropped"] as const;
export type Decision = (typeof DECISIONS)[number];

export const isDecision = (value: unknown): value is Decision =>
  DECISIONS.includes(value as Decision);

/** What resolve_previous_action_item() returns (migration 059). */
export type ResolveResult = {
  /** The outcome on record, whoever made it. */
  status: Decision;
  applied: boolean;
  /** The outcome on record is not the decision asked for. */
  conflict: boolean;
  config: Database["public"]["Tables"]["retros"]["Row"]["config"];
};

/**
 * PostgREST `or` filter for the actions that count: open ones and completed
 * ones. A carried original lives on as its successor and a dropped action was
 * given up, so neither belongs in a list, a total or a completion rate.
 */
export const COUNTED_ACTIONS = "resolution.is.null,resolution.eq.done";

/**
 * Takes over the decisions an answer brings, and nothing else: the answer may
 * be older than the row realtime has delivered meanwhile. A decision is final,
 * so one that is already known is never replaced by "pending".
 */
export function mergeReviewDecisions<T extends Json | null>(current: T, answer: unknown): T {
  const known = parseRetroConfig(current).previousActionReview;
  const answered = parseRetroConfig(answer).previousActionReview;
  if (!known || !answered) return current;

  const decided = new Map(
    answered.items.filter((i) => i.status !== "pending").map((i) => [i.id, i.status]),
  );
  if (!known.items.some((i) => i.status === "pending" && decided.has(i.id))) return current;
  return {
    ...(current as Record<string, Json>),
    previousActionReview: {
      ...known,
      items: known.items.map((i) =>
        i.status === "pending" ? { ...i, status: decided.get(i.id) ?? i.status } : i,
      ),
    },
  } as unknown as T;
}
