"use server";

import { createClient } from "@/lib/supabase/server";
import { cardRatelimit } from "@/lib/ratelimit";
import { CARD_COLUMNS, readThemedCards } from "@/lib/board-cards";
import { retroMovedOn } from "@/lib/refusal";
import { CardContentSchema, isValidUUID } from "@/lib/schemas";
import { LOOK_KEYS, lookOf, PLAIN, type AnyLook, type Look } from "@/lib/engagement/catalog";

const UNIQUE_VIOLATION = "23505";

// Answer for a card id that is already taken by a different card. Generic on
// purpose: it must not tell the caller anything about the existing row.
const CARD_CONFLICT_ERROR = "Could not save card";

/** The column is not there: the application runs before migration 077 or 086. */
const NO_SUCH_COLUMN = ["PGRST204", "42703"];
const NO_SUCH_FUNCTION = ["PGRST202", "42883"];

const NOT_ALLOWED = "42501";
/** How the older guard of the texts refuses (051). */
const REFUSED = "P0001";
const WRITING_OVER_ERROR = "The writing phase ended before your card was saved.";

/**
 * Inserts a card. `cardId`, when given, is the id the client already shows
 * the card under; a retry with the same id succeeds only when the saved row
 * is the same card (author, retro, normalized content and column). A look that
 * is not known is left out: the card counts, not how it looks.
 */
export async function createCard(
  retroId: string,
  content: string,
  columnName: string,
  cardId?: string,
  theme?: string,
  style?: Omit<AnyLook, "theme">,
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
  const look = lookOf({ ...style, theme });
  const design: Partial<Look> = Object.fromEntries(LOOK_KEYS.filter((k) => look[k] !== PLAIN[k]).map((k) => [k, look[k]]));
  const insert = (extra: Partial<Look>) =>
    supabase
      .from("retro_cards")
      .insert({
        ...(id ? { id } : {}),
        retro_id: retroId,
        content: parsed.data,
        column_name: columnName,
        author_id: user.id,
        ...extra,
      })
      .select(CARD_COLUMNS)
      .single();
  // With everything; with the design alone, which came first; as a plain card.
  const tries: Partial<Look>[] = [design, design.theme ? { theme: design.theme } : {}, {}]
    .filter((t, i, all) => !i || Object.keys(t).length < Object.keys(all[i - 1]).length);
  let saved = tries[0];
  let { data: inserted, error } = await insert(saved);
  for (const fewer of tries.slice(1)) {
    if (!error || !NO_SUCH_COLUMN.includes(error.code)) break;
    saved = fewer;
    ({ data: inserted, error } = await insert(saved));
  }

  if (error) {
    if (id && error.code === UNIQUE_VIOLATION) {
      // A retry of an insert that committed, or an id that belongs to another card.
      const { data: existing } = await readThemedCards((name) =>
        supabase.rpc(name, { p_retro_id: retroId }).eq("id", id).maybeSingle(),
      );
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
  return { card: { ...inserted!, content: parsed.data, author_id: user.id, participant_id: null, ...saved } };
}

/**
 * Changes the text of a card, and with `look` in the same step how it looks. Answers
 * with the look that was saved: outside of writing the database keeps the old one.
 */
export async function updateCardContent(cardId: string, content: string, look?: AnyLook): Promise<{ error: string; saved?: undefined } | { success: true; error?: undefined; saved?: AnyLook }> {
  if (!isValidUUID(cardId)) return { error: "Invalid card ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const parsed = CardContentSchema.safeParse(content);
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const { theme, effect, sticker, kind } = lookOf(look);
  const styled = look
    ? await supabase.rpc("save_card", { p_card_id: cardId, p_content: parsed.data, p_theme: theme, p_effect: effect, p_sticker: sticker, p_kind: kind })
    : null;
  if (styled && !styled.error) return { success: true, saved: lookOf(styled.data as AnyLook) };
  const { data: updated, error } = styled && !NO_SUCH_FUNCTION.includes(styled.error!.code)
    ? { data: null, error: styled.error }
    : await supabase.from("retro_cards").update({ content: parsed.data }).eq("id", cardId).select("id");

  if (retroMovedOn(error)) return { error: error!.message };
  // The database lets only its author change the text of a card.
  if (error?.code === NOT_ALLOWED || error?.code === REFUSED) return { error: "Card not found" };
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

  // The database deletes only the caller's own cards; others match no row.
  const { data: deleted, error } = await supabase
    .from("retro_cards")
    .delete()
    .eq("id", cardId)
    .select("id");

  if (error) return { error: error.message };
  // No row matched: not the caller's card, or already gone. Reporting success
  // would make the client tell everyone else to drop a card that may still exist.
  if (!deleted || deleted.length === 0) return { error: "Card not found" };
  return { success: true };
}
