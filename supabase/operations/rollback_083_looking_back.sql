-- Undoes 083: puts back exactly what was there before it. Changes no data. Safe to repeat.
--
-- Use it only if 083 keeps somebody out of a retro that is still open. Afterwards looking
-- at a closed retro makes a member of the team a participant again, with the application
-- from before 083. With the one after it, members who did not take part see a closed retro
-- without its groups, votes and results. So go back with the application first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS guard_new_participant ON public.retro_participants;
DROP FUNCTION IF EXISTS public.guard_new_participant();

-- As in 074.
CREATE OR REPLACE FUNCTION public.my_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rp.retro_id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid())
    AND (r.team_id IS NULL
      OR EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id))
$$;

CREATE OR REPLACE FUNCTION public.board_cards(p_retro_id uuid)
RETURNS TABLE (id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid,
               author_id uuid, author_revealed boolean, created_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.retro_id,
    CASE WHEN r.texts_are_open OR c.author_id = r.caller THEN c.content ELSE '' END,
    c.column_name, c.group_id,
    CASE WHEN c.author_revealed OR c.author_id = r.caller THEN c.participant_id END,
    CASE WHEN c.author_revealed OR c.author_id = r.caller THEN c.author_id END,
    c.author_revealed, c.created_at
  FROM (
    SELECT x.id, auth.uid() AS caller, x.phase IN ('group', 'vote', 'discuss', 'summary') AS texts_are_open,
      public.takes_part_in_retro(x.id, auth.uid()) AS takes_part,
      EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = x.team_id AND m.user_id = auth.uid()) AS in_team
    FROM public.retros x
    WHERE x.id = p_retro_id
  ) r
  JOIN public.retro_cards c ON c.retro_id = r.id
  WHERE r.takes_part OR (r.in_team AND r.texts_are_open)
$$;

-- As in 076, 078, 079 and 080.
CREATE OR REPLACE FUNCTION public.retro_mood(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN r.phase = 'lobby'
    THEN jsonb_build_object(
      'open', r.archived_at IS NULL,
      'mine', (SELECT m.mood FROM public.retro_moods m
               WHERE m.retro_id = r.id AND m.user_id = auth.uid() AND m.expires_at > now()),
      'answered', (SELECT count(*) FROM public.retro_moods m
                   WHERE m.retro_id = r.id AND m.expires_at > now() AND public.takes_part_in_retro(r.id, m.user_id)),
      'counts', NULL)
    ELSE jsonb_build_object(
      'open', false,
      'mine', NULL,
      'answered', COALESCE((SELECT x.answered FROM public.retro_mood_results x WHERE x.retro_id = r.id), 0),
      'counts', (SELECT x.counts FROM public.retro_mood_results x WHERE x.retro_id = r.id AND x.answered >= 3))
    END
  FROM public.retros r
  WHERE r.id = p_retro_id AND public.takes_part_in_retro(r.id, auth.uid())
$$;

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

CREATE OR REPLACE FUNCTION public.polls_of_retro(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id, 'question', p.question, 'options', to_jsonb(p.options), 'open', p.closed_at IS NULL,
      'answered', CASE WHEN p.closed_at IS NULL
        THEN (SELECT count(*) FROM public.retro_poll_answers a
              WHERE a.poll_id = p.id AND a.expires_at > now() AND public.takes_part_in_retro(p.retro_id, a.user_id))
        ELSE p.answered END,
      'mine', CASE WHEN p.closed_at IS NULL
        THEN (SELECT a.choice FROM public.retro_poll_answers a
              WHERE a.poll_id = p.id AND a.user_id = auth.uid() AND a.expires_at > now()) END,
      'counts', CASE WHEN p.closed_at IS NOT NULL AND p.answered >= 3 THEN to_jsonb(p.counts) END
    ) ORDER BY p.position), '[]')
  FROM public.retro_polls p
  WHERE p.retro_id = p_retro_id AND public.takes_part_in_retro(p_retro_id, auth.uid())
$$;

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

DROP FUNCTION IF EXISTS public.may_see_retro(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
