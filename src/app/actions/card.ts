"use server";

import { createClient } from "@/lib/supabase/server";
import { cardRatelimit } from "@/lib/ratelimit";
import { CardContentSchema, isValidUUID } from "@/lib/schemas";

const UNIQUE_VIOLATION = "23505";

// Answer for a card id that is already taken by a different card. Generic on
// purpose: it must not tell the caller anything about the existing row.
const CARD_CONFLICT_ERROR = "Could not save card";

const NOT_ALLOWED = "42501";
const WRITING_OVER_ERROR = "The writing phase ended before your card was saved.";

/**
 * Inserts a card. `cardId`, when given, is the id the client already shows
 * the card under; a retry with the same id succeeds only when the saved row
 * is the same card (author, retro, normalized content and column).
 */
export async function createCard(
  retroId: string,
  content: string,
  columnName: string,
  cardId?: string,
) {
  if (!isValidUUID(retroId)) return { error: "Invalid retro ID" };
  if (cardId !== undefined && !isValidUUID(cardId))
    return { error: "Invalid card ID" };
  const id = cardId?.toLowerCase();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  try {
    const { success } = await cardRatelimit.limit(user.id);
    if (!success) return { error: "Too many cards. Slow down." };
  } catch {
    // Redis unavailable — allow the request
  }

  const parsed = CardContentSchema.safeParse(content);
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  // Always a plain INSERT: an existing row is never overwritten.
  const { data: card, error } = await supabase
    .from("retro_cards")
    .insert({
      ...(id ? { id } : {}),
      retro_id: retroId,
      content: parsed.data,
      column_name: columnName,
      author_id: user.id,
    })
    .select()
    .single();

  if (error) {
    if (id && error.code === UNIQUE_VIOLATION) {
      // A retry of an insert that committed, or an id that belongs to another card.
      const { data: existing } = await supabase
        .from("retro_cards")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      const sameCard =
        !!existing &&
        existing.author_id === user.id &&
        existing.retro_id === retroId &&
        existing.content === parsed.data &&
        existing.column_name === columnName;
      return sameCard ? { card: existing } : { error: CARD_CONFLICT_ERROR };
    }
    if (error.code === NOT_ALLOWED) {
      // Cards are accepted only while writing: say so instead of naming the rule.
      const { data: retro } = await supabase.from("retros").select("phase").eq("id", retroId).maybeSingle();
      return retro && retro.phase !== "write"
        ? { error: WRITING_OVER_ERROR, writingOver: true }
        : { error: CARD_CONFLICT_ERROR };
    }
    return { error: error.message };
  }
  return { card };
}

export async function updateCardContent(cardId: string, content: string) {
  if (!isValidUUID(cardId)) return { error: "Invalid card ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const parsed = CardContentSchema.safeParse(content);
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const { data: updated, error } = await supabase
    .from("retro_cards")
    .update({ content: parsed.data })
    .eq("id", cardId)
    .eq("author_id", user.id)
    .select("id");

  if (error) return { error: error.message };
  // No row matched: not the caller's card, or no longer there. Saying so lets
  // the client undo its optimistic edit instead of showing text that was never saved.
  if (!updated || updated.length === 0) return { error: "Card not found" };
  return { success: true };
}

export async function deleteCard(cardId: string) {
  if (!isValidUUID(cardId)) return { error: "Invalid card ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  // Only allow deleting own cards
  const { data: deleted, error } = await supabase
    .from("retro_cards")
    .delete()
    .eq("id", cardId)
    .eq("author_id", user.id)
    .select("id");

  if (error) return { error: error.message };
  // No row matched: not the caller's card, or already gone. Reporting success
  // would make the client tell everyone else to drop a card that may still exist.
  if (!deleted || deleted.length === 0) return { error: "Card not found" };
  return { success: true };
}
