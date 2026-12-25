// Which playful parts there are: this build and this database decide it, and the
// "What's new" window may only tell of those.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import type { SceneName } from "@/lib/whats-new";
import { liveReactionsOn } from "./flags";

/** There is no such function (PostgREST, PostgreSQL), or no such column: the migration has not run. */
export const NOT_OFFERED = ["PGRST202", "42883", "42703"];

const PARTS: Record<string, SceneName> = { mood: "mood", themes: "designs", reactions: "reactions", polls: "polls" };

/** Asks about no retro in particular. Rejects when it cannot be known now. */
export async function offeredParts(supabase: SupabaseClient<Database>): Promise<Set<SceneName>> {
  const parts = new Set<SceneName>(liveReactionsOn() ? ["live"] : []);
  const { data, error } = await supabase.rpc("playful_offers");
  if (error && !NOT_OFFERED.includes(error.code)) throw error;
  (data ?? []).forEach((name) => { if (name in PARTS) parts.add(PARTS[name]); });
  return parts;
}
