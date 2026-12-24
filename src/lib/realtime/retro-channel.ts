import type { SupabaseClient } from "@supabase/supabase-js";
import type { TypingDraft } from "@/lib/typing-signal";
import type { Database } from "@/types/supabase";

/**
 * The live channel of a retro. It is private: the database says who may join it,
 * the participants (docs/realtime-access.md). There is no other way to open it, and
 * nothing to try instead when it is refused.
 */
export function privateRetroChannel(supabase: SupabaseClient<Database, "public">, retroId: string) {
  return supabase.channel(`retro:${retroId}`, { config: { private: true } });
}

const MAX_ID = 64;

const isId = (value: unknown): value is string => typeof value === "string" && !!value && value.length <= MAX_ID;

/** What a typing signal says, or null if it is not one. */
export function readTyping(payload: unknown): { id: string; draft: TypingDraft | null } | null {
  const { user_id: id, draft } = (payload ?? {}) as { user_id?: unknown; draft?: Partial<TypingDraft> | null };
  if (!isId(id)) return null;
  if (!draft) return { id, draft: null };
  if (typeof draft.column !== "string" || typeof draft.length !== "number") return null;
  return { id, draft: { column: draft.column, length: draft.length } };
}
