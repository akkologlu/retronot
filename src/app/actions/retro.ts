"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cardTexts } from "@/lib/card-texts";
import { announceRetro } from "@/lib/push/retro-started";
import { redirect } from "next/navigation";
import type { Database } from "@/types/supabase";
import {
  CreateRetroSchema,
  parseRetroConfig,
  type PreviousActionReview,
} from "@/lib/schemas";
import { isValidUUID } from "@/lib/schemas";
import { getPreviousPhase, NEXT_PHASE, type Phase } from "@/lib/phases";
import { nextStart, sameStart } from "@/lib/phase-visit";
import { retroMovedOn } from "@/lib/refusal";
import {
  isDecision,
  type Decision,
  type ResolveResult,
} from "@/lib/action-review";

type RetroRow = Database["public"]["Tables"]["retros"]["Row"];
type ServerSupabase = Awaited<ReturnType<typeof createClient>>;


export async function createRetro(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const parsed = CreateRetroSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const {
    name,
    teamId,
    templateType,
    voteLimit,
    writeTimerMinutes,
    voteTimerMinutes,
    requestId,
  } = parsed.data;

  const BUILT_IN = new Set([
    "start-stop-continue",
    "sad-mad-happy",
    "keep-problem-try",
  ]);
  let customColumns: string[] | undefined;
  if (!BUILT_IN.has(templateType)) {
    const { data: tpl } = await supabase
      .from("retro_templates")
      .select("columns")
      .eq("id", templateType)
      .single();
    if (tpl) {
      customColumns = (tpl.columns as { name: string }[]).map((c) => c.name);
    }
  }

  const config = {
    allowGuests: false,
    voteLimit,
    phaseTimers: {
      ...(writeTimerMinutes > 0 ? { write: writeTimerMinutes } : {}),
      ...(voteTimerMinutes > 0 ? { vote: voteTimerMinutes } : {}),
    },
    ...(customColumns ? { customColumns } : {}),
  };

  const { data: retro, error } = await supabase
    .from("retros")
    .insert({
      ...(requestId ? { id: requestId } : {}),
      name,
      team_id: teamId,
      template_type: templateType,
      created_by: user.id,
      phase: "lobby" as Phase,
      config,
    })
    .select()
    .single();

  // The same request again, because its answer was lost or it was sent twice: the
  // retro is there already. It is announced once, however often this is asked.
  if (error?.code === "23505" && requestId) {
    const { data: existing } = await supabase
      .from("retros")
      .select("id")
      .eq("id", requestId)
      .eq("created_by", user.id)
      .maybeSingle();
    if (existing) {
      after(() => announceRetro(supabase, existing.id));
      redirect(`/retro/${existing.id}`);
    }
  }
  if (error) return { error: error.message };

  await supabase.from("retro_participants").insert({
    retro_id: retro.id,
    user_id: user.id,
    online: true,
  });

  // Runs once the answer is on its way: nobody waits for it, and a failure cannot
  // touch the retro.
  after(() => announceRetro(supabase, retro.id));

  revalidatePath("/");
  redirect(`/retro/${retro.id}/lobby`);
}

// PGRST202: the function does not exist, so migration 059 is missing. There is no
// fallback: separate requests are what it replaces.
const REVIEW_UNAVAILABLE = "Action item review is not available right now";
const REVIEW_INCOMPLETE =
  "Not all open action items of the previous retro could be loaded. Try again, or let another team member moderate.";

const UNVERIFIED = "The change could not be confirmed. Reload the page to see the current state.";
const RETRO_CHANGED = "The phase or the moderator changed in the meantime.";

// Well below the most rows one answer of the API can hold (max-rows), and short
// enough for a URL.
const ITEMS_PER_REQUEST = 100;

async function loadPreviousActionReview(
  supabase: ServerSupabase,
  retro: RetroRow,
): Promise<{ review: PreviousActionReview | null; error?: string }> {
  if (!retro.team_id) return { review: null };

  // The database decides what has to be reviewed, and only starts a review with
  // exactly these. One value, so the row limit of the API does not apply to it.
  // Actions whose earlier records contradict each other are not in it: they stay
  // on the team page.
  const { data: required, error: requiredError } = await supabase.rpc(
    "reviewable_action_items",
    { p_retro_id: retro.id },
  );
  if (requiredError?.code === "PGRST202")
    return { review: null, error: REVIEW_UNAVAILABLE };
  if (requiredError) return { review: null, error: requiredError.message };
  if (!required || required.length === 0) return { review: null };

  const { data: prevRetro, error: retroError } = await supabase
    .from("retros")
    .select("id, name, config")
    .eq("team_id", retro.team_id)
    .eq("phase", "summary")
    .neq("id", retro.id)
    .is("archived_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (retroError) return { review: null, error: retroError.message };
  if (!prevRetro) return { review: null, error: REVIEW_INCOMPLETE };

  const loadItems = (ids: string[]) =>
    supabase
      .from("action_items")
      .select(
        "id, content, created_at, retro_id, card_id, carried_over_from, users!action_items_assigned_to_user_id_fkey(full_name, email)",
      )
      .eq("retro_id", prevRetro.id)
      .in("id", ids);
  const items: NonNullable<Awaited<ReturnType<typeof loadItems>>["data"]> = [];
  const texts = new Map<string, string>();
  for (let i = 0; i < required.length; i += ITEMS_PER_REQUEST) {
    const { data, error } = await loadItems(
      required.slice(i, i + ITEMS_PER_REQUEST),
    );
    if (error) return { review: null, error: error.message };
    items.push(...(data ?? []));
    const cards = await cardTexts(supabase, data ?? []);
    if (cards.error) return { review: null, error: cards.error.message };
    cards.texts.forEach((text, id) => texts.set(id, text));
  }
  if (items.length !== required.length)
    return { review: null, error: REVIEW_INCOMPLETE };
  items.sort(
    (a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      a.id.localeCompare(b.id),
  );

  // A carried copy has no card of its own, so its card comes from the review
  // the previous retro made of the original. Each review keeps it, so it
  // survives an item being carried again and again.
  const prevReviewItems =
    parseRetroConfig(prevRetro.config).previousActionReview?.items ?? [];
  const carriedCardContent = (originalId: string) =>
    prevReviewItems.find((i) => i.id === originalId)?.cardContent ?? null;

  return {
    review: {
      retroName: prevRetro.name,
      items: items.map((item) => {
        const row = item as Record<string, unknown>;
        const assignee = row.users as {
          full_name?: string | null;
          email?: string | null;
        } | null;
        return {
          id: item.id,
          content: item.content,
          assignedToName: assignee?.full_name || assignee?.email || null,
          cardContent:
            (item.card_id && texts.get(item.card_id)) ||
            (item.carried_over_from
              ? carriedCardContent(item.carried_over_from)
              : null),
          status: "pending" as const,
        };
      }),
    },
  };
}

/**
 * Writes over exactly the state that was read: the same visit of the phase, and
 * the moderator who was checked. Anything else in between leaves the row alone,
 * which `changed` tells. An answer that does not name the one row it changed
 * proves nothing and is an error.
 */
async function updateVisit(
  supabase: ServerSupabase,
  retro: RetroRow,
  values: Database["public"]["Tables"]["retros"]["Update"],
) {
  let query = supabase
    .from("retros")
    .update(values)
    .eq("id", retro.id)
    .eq("phase", retro.phase);
  if (retro.phase_started_at)
    query = query.eq("phase_started_at", retro.phase_started_at);
  else if (retro.phase_started_at === null)
    query = query.is("phase_started_at", null);
  query = retro.moderator_id
    ? query.eq("moderator_id", retro.moderator_id)
    : query.is("moderator_id", null);
  const { data, error } = await query.select("id");
  if (error) return { error, changed: false };
  if (!Array.isArray(data) || data.length > 1)
    return { error: { message: UNVERIFIED }, changed: false };
  return { error: null, changed: data.length === 1 };
}

// fromPhase and fromStart are the visit the caller saw when it asked to move. If
// the retro has already left it (double click, stale tab, delayed request), the
// request is a no-op — otherwise a second click would skip a whole phase. Pages
// from before fromStart existed do not send it.
const isOver = (retro: RetroRow, fromPhase: Phase, fromStart?: string | null) =>
  retro.phase !== fromPhase ||
  (fromStart !== undefined && !sameStart(retro.phase_started_at, fromStart));

export async function advancePhase(
  retroId: string,
  fromPhase: Phase,
  fromStart?: string | null,
) {
  if (!isValidUUID(retroId)) return { error: "Invalid retro ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro, error: fetchError } = await supabase
    .from("retros")
    .select("*")
    .eq("id", retroId)
    .single();

  if (!retro) return { error: fetchError?.message ?? "Retro not found" };

  const moderatorId = retro.moderator_id ?? retro.created_by;
  if (moderatorId !== user.id) return { error: "Not authorized" };
  if (isOver(retro, fromPhase, fromStart)) return { success: true, stale: true };

  let nextPhase = NEXT_PHASE[retro.phase];
  if (!nextPhase) return { error: "No next phase" };

  const updatePayload: Database["public"]["Tables"]["retros"]["Update"] = {};

  if (retro.phase === "lobby") {
    const { review, error: reviewError } = await loadPreviousActionReview(
      supabase,
      retro,
    );
    if (reviewError) return { error: reviewError };
    if (review) {
      nextPhase = "review";
      const config =
        retro.config && typeof retro.config === "object" && !Array.isArray(retro.config)
          ? retro.config
          : {};
      updatePayload.config = { ...config, previousActionReview: review };
    }
  }

  if (retro.phase === "review") {
    const review = parseRetroConfig(retro.config).previousActionReview;
    if (review?.items.some((item) => item.status === "pending")) {
      return { error: "Review all action items before continuing" };
    }
  }

  updatePayload.phase = nextPhase;
  if ("phase_started_at" in retro)
    updatePayload.phase_started_at = nextStart(retro.phase_started_at);

  // Of two calls that race, the second changes no row and must not report a move.
  const { error, changed } = await updateVisit(supabase, retro, updatePayload);

  if (error) return { error: error.message };
  if (!changed) return { success: true, stale: true };
  return { success: true, nextPhase };
}

export async function goToPreviousPhase(
  retroId: string,
  fromPhase: Phase,
  fromStart?: string | null,
) {
  if (!isValidUUID(retroId)) return { error: "Invalid retro ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro, error: fetchError } = await supabase
    .from("retros")
    .select("*")
    .eq("id", retroId)
    .single();

  if (!retro) return { error: fetchError?.message ?? "Retro not found" };

  const moderatorId = retro.moderator_id ?? retro.created_by;
  if (moderatorId !== user.id) return { error: "Not authorized" };
  if (isOver(retro, fromPhase, fromStart)) return { success: true, stale: true };

  const previousPhase = getPreviousPhase(retro);
  if (!previousPhase) return { error: "No previous phase" };

  const { error, changed } = await updateVisit(supabase, retro, {
    phase: previousPhase,
    phase_started_at: nextStart(retro.phase_started_at),
  });

  if (error) return { error: error.message };
  if (!changed) return { success: true, stale: true };
  return { success: true, previousPhase };
}

export async function setDiscussionCard(
  retroId: string,
  cardId: string | null,
  fromStart?: string | null,
) {
  if (!isValidUUID(retroId)) return { error: "Invalid retro ID" };
  if (cardId !== null && !isValidUUID(cardId))
    return { error: "Invalid card ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro } = await supabase
    .from("retros")
    .select("*")
    .eq("id", retroId)
    .single();

  if (!retro) return { error: "Retro not found" };

  const moderatorId = retro.moderator_id ?? retro.created_by;
  if (moderatorId !== user.id) return { error: "Not authorized" };

  if (retro.phase !== "discuss") return { error: "Wrong phase" };
  if (isOver(retro, "discuss", fromStart)) return { error: RETRO_CHANGED };

  const { error, changed } = await updateVisit(supabase, retro, {
    current_discussion_card_id: cardId,
  });

  if (error) return { error: error.message };
  if (!changed) return { error: RETRO_CHANGED };
  return { success: true };
}

export async function archiveRetro(
  retroId: string,
): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro } = await supabase
    .from("retros")
    .select("created_by")
    .eq("id", retroId)
    .single();

  if (!retro || retro.created_by !== user.id)
    return { error: "Not authorized" };

  const { error } = await supabase
    .from("retros")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", retroId);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}

export async function unarchiveRetro(
  retroId: string,
): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro } = await supabase
    .from("retros")
    .select("created_by")
    .eq("id", retroId)
    .single();

  if (!retro || retro.created_by !== user.id)
    return { error: "Not authorized" };

  const { error } = await supabase
    .from("retros")
    .update({ archived_at: null })
    .eq("id", retroId);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}

export async function adjustPhaseTimer(
  retroId: string,
  remainingMinutes: number,
  fromStart?: string | null,
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: retro } = await supabase
    .from("retros")
    .select("*")
    .eq("id", retroId)
    .single();

  if (!retro) return { error: "Retro not found" };

  const moderatorId = retro.moderator_id ?? retro.created_by;
  if (moderatorId !== user.id) return { error: "Not authorized" };

  const phase = retro.phase;
  if (phase !== "write" && phase !== "vote")
    return { error: "No timer for this phase" };
  if (!retro.phase_started_at) return { error: "Phase not started" };
  if (isOver(retro, phase, fromStart)) return { error: RETRO_CHANGED };

  const elapsedMs = Date.now() - new Date(retro.phase_started_at).getTime();
  // Round total (elapsed + remaining) to nearest minute to minimise drift
  const newDuration = Math.round(
    (elapsedMs + Math.max(0, remainingMinutes) * 60_000) / 60_000,
  );
  const clamped = Math.max(1, Math.min(120, newDuration));

  const config = parseRetroConfig(retro.config);
  // Spread the stored value, not the parsed one: parsing drops unknown keys and
  // falls back to defaults when anything in the config is invalid.
  const stored = retro.config as Record<string, unknown> | null;
  const newConfig = {
    ...stored,
    phaseTimers: {
      ...config.phaseTimers,
      [phase]: clamped,
    },
  } as RetroRow["config"];

  // The whole config is written, so only over the state it was read from. The
  // start time also changes when the retro went back to its review in between.
  const { error, changed } = await updateVisit(supabase, retro, {
    config: newConfig,
  });

  if (error) return { error: error.message };
  if (!changed) return { error: RETRO_CHANGED };
  return { success: true };
}

export async function transferModerator(retroId: string, newUserId: string) {
  if (!isValidUUID(retroId) || !isValidUUID(newUserId))
    return { error: "Invalid ID" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  // moderator_id can only change through this RPC (migration 058).
  const { error } = await supabase.rpc("transfer_moderator", {
    p_retro_id: retroId,
    p_new_user_id: newUserId,
  });

  if (error) return { error: error.message };
  return { success: true };
}

export async function autoTransferModerator(
  retroId: string,
  newUserId: string,
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== newUserId) return { error: "Not authenticated" };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await supabase.rpc("claim_moderator", {
    p_retro_id: retroId,
  });
  if (error) return { error: error.message };
  return { success: true };
}

export async function revealCardAuthor(cardId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  // The database lets only its author reveal a card.
  const { data: revealed, error } = await supabase
    .from("retro_cards")
    .update({ author_revealed: true })
    .eq("id", cardId)
    .select("id");

  if (error) return { error: error.code === "42501" && !retroMovedOn(error) ? "Not your card" : error.message };
  if (!revealed?.length) return { error: "Card not found" };
  return { success: true };
}

/**
 * Decides what happens to an open action item from the previous retro. The
 * database makes the decision and the review change together (migration 059),
 * so repeating a request after a lost answer is safe. `config` is the retro's
 * config after the call; it also comes with a conflict, so that the caller can
 * show the outcome on record.
 */
export async function resolvePreviousActionItem(
  retroId: string,
  itemId: string,
  decision: Decision,
): Promise<{ success?: true; error?: string; config?: RetroRow["config"] }> {
  if (!isValidUUID(retroId) || !isValidUUID(itemId))
    return { error: "Invalid ID" };
  if (!isDecision(decision)) return { error: "Invalid decision" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data, error } = await supabase.rpc("resolve_previous_action_item", {
    p_retro_id: retroId,
    p_item_id: itemId,
    p_decision: decision,
  });
  if (error?.code === "PGRST202") return { error: REVIEW_UNAVAILABLE };
  if (error) return { error: error.message };

  const result = data as unknown as ResolveResult;
  if (result.conflict)
    return {
      error: `This action item was already marked as ${result.status}`,
      config: result.config,
    };
  return { success: true, config: result.config };
}
