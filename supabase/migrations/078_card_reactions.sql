-- Reactions on cards: everybody sees how many, nobody sees who.
--
-- 1. From grouping until the retro is finished, whoever takes part can put up to five
--    different reactions on a card and take them back. During writing there are none to
--    see, also after going back to it. In a finished or archived retro they stay as
--    they are.
-- 2. The table cannot be read or written through the API. card_reactions() gives the
--    totals and the caller's own choices.
-- 3. set_card_reaction() says what should be, not "the other way round": a request that
--    is repeated, or two tabs that ask for the same, count once.
--
-- They have nothing to do with votes: another table, and nothing reads them to order cards.
--
-- Adds one table, one sequence and two functions. Changes nothing that exists. Works
-- with the application before and after it. Needs 074. Safe to repeat.
-- Before: supabase/checks/985_engagement_preflight.sql
-- Undo:   supabase/operations/rollback_078_card_reactions.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migration 074 has to be in place first';
  END IF;
END $$;

-- The names of src/lib/engagement/catalog.ts: ten emoji and twelve small animations.
CREATE TABLE IF NOT EXISTS public.retro_card_reactions (
  card_id uuid NOT NULL REFERENCES public.retro_cards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reaction text NOT NULL CONSTRAINT retro_card_reactions_known CHECK (reaction IN (
    'thumbs_up', 'heart', 'joy', 'wow', 'sad', 'fire', 'clap', 'rocket', 'hundred', 'raised_hands',
    'applause', 'mind_blown', 'facepalm', 'this_is_fine', 'celebration', 'happy_dance',
    'crying', 'shocked', 'slow_clap', 'coffee_needed', 'legendary', 'mission_accomplished')),
  retro_id uuid NOT NULL REFERENCES public.retros(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id, reaction)
);
CREATE INDEX IF NOT EXISTS retro_card_reactions_retro ON public.retro_card_reactions (retro_id, card_id);
ALTER TABLE public.retro_card_reactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_card_reactions FROM PUBLIC, anon, authenticated;

-- Orders the answers that one person gets to several quick changes of a card.
CREATE SEQUENCE IF NOT EXISTS public.retro_card_reactions_rev;
REVOKE ALL ON SEQUENCE public.retro_card_reactions_rev FROM PUBLIC, anon, authenticated;

-- Of all cards, or of p_card_ids only: after a change nobody has to read the whole board.
CREATE OR REPLACE FUNCTION public.card_reactions(p_retro_id uuid, p_card_ids uuid[] DEFAULT NULL)
RETURNS TABLE (card_id uuid, counts jsonb, mine text[])
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT x.card_id, jsonb_object_agg(x.reaction, x.n), COALESCE(array_agg(x.reaction ORDER BY x.reaction) FILTER (WHERE x.own), '{}')
  FROM (
    SELECT c.card_id, c.reaction, count(*) AS n, bool_or(c.user_id = auth.uid()) AS own
    FROM public.retro_card_reactions c
    WHERE c.retro_id = p_retro_id AND (p_card_ids IS NULL OR c.card_id = ANY (p_card_ids))
      AND EXISTS (SELECT 1 FROM public.retros r WHERE r.id = p_retro_id AND r.phase IN ('group', 'vote', 'discuss', 'summary'))
      AND public.takes_part_in_retro(p_retro_id, auth.uid())
    GROUP BY c.card_id, c.reaction
  ) x
  GROUP BY x.card_id
$$;

CREATE OR REPLACE FUNCTION public.set_card_reaction(p_card_id uuid, p_reaction text, p_on boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_answer jsonb;
BEGIN
  SELECT c.retro_id INTO v_retro_id FROM public.retro_cards c WHERE c.id = p_card_id;
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  -- As for votes (068): a phase change that is being saved is waited for.
  PERFORM 1 FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase IN ('group', 'vote', 'discuss') AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reactions are closed in this phase' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;

  -- One change of a card's reactions after the other, so that the limit holds and the
  -- totals that are returned belong to their number. Grouping does not wait for this.
  PERFORM pg_advisory_xact_lock(hashtextextended('retro_card_reactions:' || p_card_id, 0));
  IF p_on THEN
    INSERT INTO public.retro_card_reactions (card_id, user_id, reaction, retro_id)
    VALUES (p_card_id, auth.uid(), p_reaction, v_retro_id)
    ON CONFLICT DO NOTHING;
    IF FOUND AND (SELECT count(*) FROM public.retro_card_reactions c WHERE c.card_id = p_card_id AND c.user_id = auth.uid()) > 5 THEN
      RAISE EXCEPTION 'You can use up to 5 different reactions on a card' USING ERRCODE = '23514', HINT = 'limit';
    END IF;
  ELSE
    DELETE FROM public.retro_card_reactions c
    WHERE c.card_id = p_card_id AND c.user_id = auth.uid() AND c.reaction = p_reaction;
  END IF;

  SELECT jsonb_build_object(
    'card_id', p_card_id,
    'rev', nextval('public.retro_card_reactions_rev'),
    'counts', COALESCE(jsonb_object_agg(x.reaction, x.n), '{}'),
    'mine', COALESCE(jsonb_agg(x.reaction ORDER BY x.reaction) FILTER (WHERE x.own), '[]'))
  INTO v_answer
  FROM (SELECT c.reaction, count(*) AS n, bool_or(c.user_id = auth.uid()) AS own
        FROM public.retro_card_reactions c WHERE c.card_id = p_card_id GROUP BY c.reaction) x;
  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION public.card_reactions(uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_card_reaction(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.card_reactions(uuid, uuid[]), public.set_card_reaction(uuid, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
