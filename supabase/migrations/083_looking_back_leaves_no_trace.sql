-- Who opens a finished or archived retro only looks: it does not make them a participant.
--
-- The page wrote an entry for every member of the team who opened a retro for the first
-- time, also years after it ended. So the list of people who took part, and the numbers
-- of the team, grew by looking. The page could not do without: groups, votes and the
-- results of moods, polls and reactions were only shown to people with an entry.
--
-- 1. Nobody becomes a participant of a closed retro any more, whichever way the request
--    comes: the page, the link, the invitation or the API. It is left out, without an
--    error, so that the application from before this keeps working. A retro that ends at
--    this moment and somebody who joins wait for each other.
-- 2. Members of the team see a closed retro as participants see it. Until now opening it
--    was enough for that, so nobody sees more than before. Open retros stay as they are.
--
-- Closed is what the guards of 068 and 075 call closed: the phase is summary, or it is
-- archived. A retro brought back from the archive takes participants again.
--
-- Changes no data: entries that came from looking cannot be told from real ones. Apply
-- it before the application that needs it. Needs 074, 076, 078, 079 and 080. Safe to
-- repeat; after running one of 074, 076, 078, 079 or 080 again, run this again too.
-- Undo: supabase/operations/rollback_083_looking_back.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL OR to_regprocedure('public.my_retro_ids()') IS NULL
     OR to_regprocedure('public.retro_mood(uuid)') IS NULL OR to_regprocedure('public.card_reactions(uuid, uuid[])') IS NULL
     OR to_regprocedure('public.polls_of_retro(uuid)') IS NULL OR to_regprocedure('public.playful_state(uuid, text[], uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 074, 076, 078, 079 and 080 have to be in place first';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. No new entry
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_new_participant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_closed boolean;
BEGIN
  -- Not a request of a person: the SQL editor, or a backup that is being restored.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  -- FOR SHARE: waits for a phase change that is being saved, and that change waits for
  -- this entry. For anybody else nothing is decided here; the rules of the table refuse
  -- them the same way whether the retro is closed or not.
  SELECT r.phase = 'summary' OR r.archived_at IS NOT NULL INTO v_closed
  FROM public.retros r
  WHERE r.id = NEW.retro_id
    AND EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = auth.uid())
  FOR SHARE OF r;
  IF v_closed THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_new_participant() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER guard_new_participant
  BEFORE INSERT ON public.retro_participants
  FOR EACH ROW EXECUTE FUNCTION public.guard_new_participant();

-- ---------------------------------------------------------------------------
-- 2. Reading without one
-- ---------------------------------------------------------------------------

-- As in 074, and in addition the closed retros of the caller's teams. The rules for
-- reading groups, votes, cards and actions and those of the live channel ask this.
-- Voting asks my_participant_ids(), and the guards of 075 keep a closed retro as it is.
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
  UNION
  SELECT r.id FROM public.team_members tm JOIN public.retros r ON r.team_id = tm.team_id
  WHERE tm.user_id = (SELECT auth.uid()) AND (r.phase = 'summary' OR r.archived_at IS NOT NULL)
$$;

-- For the functions below only.
CREATE OR REPLACE FUNCTION public.may_see_retro(p_retro_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.takes_part_in_retro(p_retro_id, auth.uid()) OR EXISTS (
    SELECT 1 FROM public.retros r JOIN public.team_members m ON m.team_id = r.team_id
    WHERE r.id = p_retro_id AND m.user_id = auth.uid() AND (r.phase = 'summary' OR r.archived_at IS NOT NULL))
$$;
REVOKE ALL ON FUNCTION public.may_see_retro(uuid) FROM PUBLIC, anon, authenticated;

-- As in 074, 076, 078, 079 and 080, except for who may ask: may_see_retro(). What the
-- board hides from those who took part, it hides from everybody.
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
      public.may_see_retro(x.id) AS takes_part,
      EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = x.team_id AND m.user_id = auth.uid()) AS in_team
    FROM public.retros x
    WHERE x.id = p_retro_id
  ) r
  JOIN public.retro_cards c ON c.retro_id = r.id
  WHERE r.takes_part OR (r.in_team AND r.texts_are_open)
$$;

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
  WHERE r.id = p_retro_id AND public.may_see_retro(r.id)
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
      AND public.may_see_retro(p_retro_id)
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
  WHERE p.retro_id = p_retro_id AND public.may_see_retro(p_retro_id)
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
  RETURN v_answer || jsonb_build_object('offers', to_jsonb(v_offers));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
