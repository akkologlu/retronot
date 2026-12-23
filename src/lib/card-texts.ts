// The texts of cards that something else points to, such as the action items of
// earlier retros. Asked per retro through board_cards(), like every other read.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

export async function cardTexts(
  supabase: SupabaseClient<Database>,
  items: { retro_id: string; card_id: string | null }[],
): Promise<{ texts: Map<string, string>; error: { message: string } | null }> {
  const wanted = new Map<string, Set<string>>();
  items.forEach(({ retro_id, card_id }) => {
    if (card_id) wanted.set(retro_id, (wanted.get(retro_id) ?? new Set()).add(card_id));
  });
  const answers = await Promise.all(
    [...wanted].map(([retroId, ids]) =>
      supabase.rpc("board_cards", { p_retro_id: retroId }).in("id", [...ids]).select("id, content"),
    ),
  );
  return {
    texts: new Map(answers.flatMap(({ data }) => (data ?? []).map((c) => [c.id, c.content] as const))),
    error: answers.find((a) => a.error)?.error ?? null,
  };
}
