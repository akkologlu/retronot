-- For the lobby: what the team did last time.
--
-- team_recap() gives at most three things about the previous retro of the team (the one that
-- a review of actions looks at, 062): the topic with the most votes, one action that was
-- done, one that is open. Only to people in the lobby who may open that retro as well. If two
-- topics share the first place both are named, if more, none. Texts are cut to 120
-- characters. Nothing is written down anywhere: no table, no column, no job.
--
-- playful_state() gets the parts 'recap' and 'build' (089), so neither is a request of its
-- own. Without 089 it leaves 'build' out.
--
-- Changes no existing row. Works with the application before it. Needs 074, 080 and 083.
-- Safe to repeat; after running 080, 083 or 086 again, run this again too.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/974_lobby_and_build_preflight.sql
-- Undo:   supabase/operations/rollback_090_lobby_stories.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.may_see_retro(uuid)') IS NULL
     OR to_regprocedure('public.playful_state(uuid, text[], uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 074, 080 and 083 have to be in place first';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Last time
-- ---------------------------------------------------------------------------

-- One line of at most 120 characters.
CREATE OR REPLACE FUNCTION public.recap_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN length(x) > 120 THEN rtrim(left(x, 119)) || '…' ELSE x END
  FROM (SELECT btrim(regexp_replace(p_text, '\s+', ' ', 'g')) AS x) t
$$;

CREATE OR REPLACE FUNCTION public.team_recap(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH last AS (
    SELECT p.id FROM public.retros r JOIN public.retros p ON p.team_id = r.team_id
    WHERE r.id = p_retro_id AND r.phase = 'lobby' AND r.archived_at IS NULL AND public.takes_part_in_retro(r.id, auth.uid())
      AND p.id <> r.id AND p.phase = 'summary' AND p.archived_at IS NULL
    ORDER BY p.created_at DESC, p.id DESC LIMIT 1
  ), seen AS (
    -- Asked on its own: being in this lobby does not open the other retro.
    SELECT l.id FROM last l WHERE public.may_see_retro(l.id)
  ), topic AS (
    SELECT COALESCE(g.id, c.id) AS id, COALESCE(g.created_at, c.created_at) AS created_at,
      -- A group that nobody named is called by its oldest card.
      COALESCE(NULLIF(NULLIF(btrim(g.name), ''), 'Group'), (array_agg(c.content ORDER BY c.created_at, c.id))[1]) AS title,
      sum((SELECT count(*) FROM public.retro_votes v WHERE v.card_id = c.id)) AS votes
    FROM public.retro_cards c JOIN seen s ON s.id = c.retro_id LEFT JOIN public.retro_groups g ON g.id = c.group_id
    GROUP BY COALESCE(g.id, c.id), COALESCE(g.created_at, c.created_at), g.name
  ), winners AS (
    SELECT t.* FROM topic t WHERE t.votes > 0 AND t.votes = (SELECT max(x.votes) FROM topic x)
  ), action AS (
    SELECT a.content, a.created_at, a.id, a.carried_over_from IS NOT NULL AS carried,
      a.completed IS TRUE OR a.resolution = 'done' AS done, a.resolution IS NULL AND a.completed IS NOT TRUE AS open
    FROM public.action_items a JOIN seen s ON s.id = a.retro_id
  ), brief AS (
    SELECT (SELECT CASE WHEN count(*) <= 2 THEN jsonb_agg(t.title ORDER BY t.created_at, t.id) END FROM winners t) AS topics,
      (SELECT a.content FROM action a WHERE a.done ORDER BY a.created_at, a.id LIMIT 1) AS done,
      (SELECT jsonb_build_object('text', a.content, 'carried', a.carried) FROM action a WHERE a.open ORDER BY a.created_at, a.id LIMIT 1) AS open
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'topics', (SELECT jsonb_agg(public.recap_text(t.x) ORDER BY t.i) FROM jsonb_array_elements_text(b.topics) WITH ORDINALITY AS t (x, i)),
    'done', public.recap_text(b.done),
    'open', CASE WHEN b.open IS NOT NULL THEN jsonb_build_object('text', public.recap_text(b.open ->> 'text'), 'carried', b.open -> 'carried') END))
  FROM brief b WHERE (b.topics, b.done, b.open) IS DISTINCT FROM (NULL::jsonb, NULL::text, NULL::jsonb)
$$;

REVOKE ALL ON FUNCTION public.team_recap(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.team_recap(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.recap_text(text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. In the request that a page makes anyway
-- ---------------------------------------------------------------------------

-- As in 080 and 086, with the parts of 089 and 090.
CREATE OR REPLACE FUNCTION public.playful_offers()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(x.part ORDER BY x.part) FILTER (WHERE to_regprocedure(x.needs) IS NOT NULL), '{}')
  FROM (VALUES ('mood', 'public.retro_mood(uuid)'), ('themes', 'public.board_cards_themed(uuid)'),
    ('reactions', 'public.card_reactions(uuid, uuid[])'), ('polls', 'public.polls_of_retro(uuid)'),
    ('looks', 'public.save_card(uuid, text, text, text, text, text)'), ('same_here', 'public.set_same_here(uuid, boolean)'),
    ('own_name', 'public.reveal_myself(uuid, timestamptz)'), ('blind_votes', 'public.my_counted_retro_ids()'),
    ('volunteer', 'public.volunteer_for_action(uuid)'), ('build', 'public.build_stage(uuid)'),
    ('recap', 'public.team_recap(uuid)')) AS x (part, needs)
$$;

-- As in 083, with two more parts.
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
  IF NOT public.may_see_retro(p_retro_id) THEN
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
  IF 'recap' = ANY (v_offers) AND (p_parts IS NULL OR 'recap' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('recap', public.team_recap(p_retro_id));
  END IF;
  IF 'build' = ANY (v_offers) AND (p_parts IS NULL OR 'build' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('build', public.build_stage(p_retro_id));
  END IF;
  RETURN v_answer || jsonb_build_object('offers', to_jsonb(v_offers));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
