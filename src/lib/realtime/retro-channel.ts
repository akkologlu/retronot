import type { SupabaseClient } from "@supabase/supabase-js";
import type { GroupSuggestion } from "@/lib/ai";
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

const MAX_SUGGESTIONS = 50;
const MAX_SUGGESTED_CARDS = 500;
const MAX_NAME = 120;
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

/** The suggestions a message brings, or null if it does not say. */
export function readSuggestions(payload: unknown): GroupSuggestion[] | null {
  const list = (payload as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return null;
  const names = new Set<string>();
  return list.slice(0, MAX_SUGGESTIONS).flatMap((s: Partial<GroupSuggestion> | null) => {
    if (typeof s?.name !== "string" || !Array.isArray(s.cardIds)) return [];
    const name = s.name.trim().slice(0, MAX_NAME);
    if (!name || names.has(name)) return [];
    names.add(name);
    return [{ name, cardIds: [...new Set(s.cardIds.filter(isId))].slice(0, MAX_SUGGESTED_CARDS) }];
  });
}
