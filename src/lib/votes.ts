// Saving votes. They go to the database directly: it knows the rules (068), and
// server actions of one page wait for each other, so that several quick votes
// took seconds to reach the others.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { withWriteTimeout } from "@/lib/store/card-write-queue";

type VoteRow = Database["public"]["Tables"]["retro_votes"]["Row"];
type Client = SupabaseClient<Database>;
type Answer<T> = { data: T | null; error: { message: string } | null; status: number };

// Votes go out together, except where the order matters: a vote is taken back
// only after it was saved, and one given for it only after that.
const saving = new Map<string, Promise<unknown>>();
const removing = new Set<Promise<unknown>>();

/** The answer, or null if there was none: the request may have been carried out all the same. */
async function send<T>(request: () => PromiseLike<Answer<T>>, after: Iterable<Promise<unknown>>) {
  await Promise.allSettled([...after]);
  try {
    const answer = await withWriteTimeout(request());
    return answer.error && (answer.status === 0 || answer.status >= 500) ? null : answer;
  } catch {
    return null;
  }
}

export async function saveVote(supabase: Client, { id, retro_id, card_id, participant_id }: VoteRow) {
  const request = send(
    () => supabase.from("retro_votes").insert({ id, retro_id, card_id, participant_id }).select().single(),
    removing,
  );
  saving.set(id, request);
  const answer = await request;
  saving.delete(id);
  return answer && (answer.error ? { error: answer.error.message } : { vote: answer.data as VoteRow | null });
}

export async function deleteVote(supabase: Client, id: string) {
  const own = saving.get(id);
  // No row matched: it is gone already, or was never saved.
  const request = send(() => supabase.from("retro_votes").delete().eq("id", id).select("id"), own ? [own] : []);
  removing.add(request);
  const answer = await request;
  removing.delete(request);
  return answer && (answer.error ? { error: answer.error.message } : { success: true });
}
