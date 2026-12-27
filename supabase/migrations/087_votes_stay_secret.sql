-- Votes of others are secret until voting ends, and the end decides the first topic.
--
-- 1. Everybody who took part could read every vote of a retro at any time, with the
--    entry of the person who gave it. Now only one's own are given out while the retro
--    votes, also to the moderator. When it discusses, and afterwards, all of them are, as
--    before. Back in voting or grouping they are secret again. The change feed asks the
--    same rule for every vote that is added.
-- 2. The request that ends voting waits for votes that are being saved and refuses later
--    ones; that is so since 068. It now also sets the topic with the most votes as the
--    first one, from exactly those votes. No further request is needed for that. Equal
--    totals: the order in which voting shows them, groups first, then the older one.
--
-- The change feed cannot ask a rule about a vote that is taken back: whoever listens to
-- it learns the id of the vote, which says neither the card nor the person.
--
-- Changes no data. The application before this shows only one's own votes during voting,
-- and its pages that stay open over the end of voting show wrong totals until they are
-- loaded again: apply it when no retro is voting, after the application that needs it.
-- Needs 068, 074 and 083. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/975_card_moments_preflight.sql
-- Undo:   supabase/operations/rollback_087_secret_votes.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_others text;
BEGIN
  IF to_regprocedure('public.my_retro_ids()') IS NULL OR to_regprocedure('public.my_participant_ids()') IS NULL
     OR to_regprocedure('public.may_see_retro(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.retro_votes'::regclass AND t.tgname = 'a_guard_votes' AND t.tgenabled IN ('O', 'A')) THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 068, 074 and 083 have to be in place first';
  END IF;
  -- Rules add up: another one for reading would go on giving out every vote.
  SELECT string_agg(p.polname, ', ' ORDER BY p.polname) INTO v_others
  FROM pg_policy p
  WHERE p.polrelid = 'public.retro_votes'::regclass AND p.polcmd IN ('r', '*') AND p.polname <> 'Participants can view votes';
  IF v_others IS NOT NULL OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = 'public.retro_votes'::regclass
                                         AND p.polcmd = 'r' AND p.polname = 'Participants can view votes') THEN
    RAISE EXCEPTION 'Nothing was changed: the rules for reading votes are not the known one: %', COALESCE(v_others, 'it is missing');
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.retro_votes'::regclass) THEN
    RAISE EXCEPTION 'Nothing was changed: the rules for votes are turned off';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.my_counted_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT r.id FROM public.my_retro_ids() AS m (id) JOIN public.retros r ON r.id = m.id
  WHERE r.phase IN ('discuss', 'summary')
$$;
REVOKE ALL ON FUNCTION public.my_counted_retro_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_counted_retro_ids() TO anon, authenticated;

ALTER POLICY "Participants can view votes" ON public.retro_votes
  USING (
    retro_id IN (SELECT public.my_retro_ids())
    AND (participant_id IN (SELECT public.my_participant_ids())
      OR retro_id IN (SELECT public.my_counted_retro_ids()))
  );

-- The order of src/lib/topics.ts. The topic of a group is its oldest card.
CREATE OR REPLACE FUNCTION public.first_topic(p_retro_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.card_id FROM (
    SELECT COALESCE(g.id, c.id) AS id, g.id IS NOT NULL AS is_group, COALESCE(g.created_at, c.created_at) AS created_at,
      (array_agg(c.id ORDER BY c.created_at, c.id))[1] AS card_id,
      sum((SELECT count(*) FROM public.retro_votes v WHERE v.card_id = c.id)) AS votes
    FROM public.retro_cards c LEFT JOIN public.retro_groups g ON g.id = c.group_id
    WHERE c.retro_id = p_retro_id
    GROUP BY 1, 2, 3
  ) t
  ORDER BY t.votes DESC, t.is_group DESC, t.created_at, t.id
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.first_topic(uuid) FROM PUBLIC, anon, authenticated;

-- Before the row is written, and after its lock is held: every vote that was accepted
-- is counted, and no other one comes.
CREATE OR REPLACE FUNCTION public.set_first_topic()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.phase = 'vote' AND NEW.phase = 'discuss' THEN
    NEW.current_discussion_card_id := public.first_topic(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.set_first_topic() FROM PUBLIC, anon, authenticated;

-- Its name puts it after the guards.
CREATE OR REPLACE TRIGGER set_first_topic
  BEFORE UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.set_first_topic();

NOTIFY pgrst, 'reload schema';
COMMIT;
