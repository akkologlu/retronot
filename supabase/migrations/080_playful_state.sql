-- The check-in, the polls and the reactions of a retro in one request instead of three.
--
-- A page asks when it opens the retro, when its connection was away, and when somebody
-- says that something changed. Messages between pages never carry a result: whoever
-- can write to the channel could make one up. So this is where every page gets them.
--
-- playful_offers() says which of the four parts this database has: mood, themes,
-- reactions, polls. The same for everybody.
-- playful_state() returns
--   offers     the same
--   mood       retro_mood() (076)
--   polls      polls_of_retro() (079)
--   reactions  card_reactions() (078), of all cards or of p_card_ids. NULL while people
--              write and there are some from before: they are read once writing is over.
-- p_parts asks for some of the last three only. Whoever does not take part gets NULL.
--
-- Decides nothing itself about answers and totals: that is up to the functions of 076,
-- 078 and 079. If one of them is not applied or was undone, its part is missing here
-- and the others work. Adds two functions, changes nothing that exists. Needs 074.
-- Safe to repeat.
-- Before: supabase/checks/985_engagement_preflight.sql
-- Undo:   supabase/operations/rollback_080_playful_state.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migration 074 has to be in place first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.playful_offers()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(x.part ORDER BY x.part) FILTER (WHERE to_regprocedure(x.needs) IS NOT NULL), '{}')
  FROM (VALUES ('mood', 'public.retro_mood(uuid)'), ('themes', 'public.board_cards_themed(uuid)'),
    ('reactions', 'public.card_reactions(uuid, uuid[])'), ('polls', 'public.polls_of_retro(uuid)')) AS x (part, needs)
$$;

-- plpgsql, because it looks for the other functions only when it comes to them.
CREATE OR REPLACE FUNCTION public.playful_state(p_retro_id uuid, p_parts text[] DEFAULT NULL, p_card_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_offers text[] := public.playful_offers();
  v_answer jsonb := '{}';
  v_reactions jsonb;
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RETURN NULL;
  END IF;

  IF 'mood' = ANY (v_offers) AND (p_parts IS NULL OR 'mood' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('mood', public.retro_mood(p_retro_id));
  END IF;
  IF 'polls' = ANY (v_offers) AND (p_parts IS NULL OR 'polls' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('polls', public.polls_of_retro(p_retro_id));
  END IF;
  IF 'reactions' = ANY (v_offers) AND (p_parts IS NULL OR 'reactions' = ANY (p_parts)) THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') INTO v_reactions FROM public.card_reactions(p_retro_id, p_card_ids) c;
    IF v_reactions = '[]' AND EXISTS (SELECT 1 FROM public.retros r WHERE r.id = p_retro_id AND r.phase IN ('lobby', 'review', 'write'))
       AND EXISTS (SELECT 1 FROM public.retro_card_reactions c WHERE c.retro_id = p_retro_id) THEN
      v_reactions := 'null';
    END IF;
    v_answer := v_answer || jsonb_build_object('reactions', v_reactions);
  END IF;
  RETURN v_answer || jsonb_build_object('offers', to_jsonb(v_offers));
END;
$$;
REVOKE ALL ON FUNCTION public.playful_offers(), public.playful_state(uuid, text[], uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.playful_offers(), public.playful_state(uuid, text[], uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
