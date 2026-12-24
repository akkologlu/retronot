-- What people write stays theirs until writing is over, and who wrote it until
-- they say so. This closes the ways around the application, which already reads
-- the cards through board_cards() (069).
--
-- Until now the table and the change feed handed out every text and every author
-- to everybody in the team, at any time.
--
-- 1. While people write, the table and the change feed give everybody their own
--    cards only. From grouping on, they give the whole team all of them, as before.
--    Moderating makes no difference. Going back to writing closes them again.
-- 2. Nobody reads the text from the table. The change feed keeps every version of a
--    row and delivers it by the rules of the moment it is sent: what somebody took
--    out of a card just before grouping would still arrive, as the value before the
--    change or in a late message. Without the right it has no text at all, and
--    board_cards() gives what is saved now. Saving a text needs no right to read it.
-- 3. Nobody reads the author columns, filters by them or changes them. The author
--    of one's own and of revealed cards comes from board_cards().
--    Changing them has to be closed as well: 069 refuses a different author and
--    accepts the same one, so a guess would be answered.
--
-- Changes no data. An application that still reads these columns gets an error
-- instead of the cards: the one that reads through board_cards() has to be live
-- first. Needs 064 and 069. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
-- Before: supabase/checks/991_card_privacy_preflight.sql
-- Undo:   supabase/operations/rollback_070_card_privacy.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.my_retro_ids()') IS NULL
     OR to_regprocedure('public.board_cards(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.retro_cards') AND t.tgname = 'protect_card_owner'
                    AND t.tgfoid = to_regprocedure('public.protect_card_owner()') AND t.tgenabled IN ('O', 'A'))
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.retro_cards')) THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 064 and 069 have to be in place first';
  END IF;
  -- Rules for reading add up: one this file does not know would leave the cards open.
  IF (SELECT array_agg(polname::text ORDER BY polname) FROM pg_policy
      WHERE polrelid = to_regclass('public.retro_cards') AND polcmd IN ('r', '*'))
     IS DISTINCT FROM ARRAY['Participants can view cards', 'Team members can view cards'] THEN
    RAISE EXCEPTION 'Nothing was changed: the rules for reading cards are not the expected ones';
  END IF;
END $$;

-- The caller's retros whose texts are open: the same phases as in board_cards().
-- Like the functions of 064 it reads directly, once per statement, and only ever
-- answers about the caller.
CREATE OR REPLACE FUNCTION public.my_open_retro_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid()) AND r.phase IN ('group', 'vote', 'discuss', 'summary')
  UNION ALL
  SELECT r.id FROM public.team_members tm JOIN public.retros r ON r.team_id = tm.team_id
  WHERE tm.user_id = (SELECT auth.uid()) AND r.phase IN ('group', 'vote', 'discuss', 'summary')
$$;

-- anon keeps EXECUTE: the rules apply to it too, and it must get no rows, as before, not an error.
REVOKE ALL ON FUNCTION public.my_open_retro_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_open_retro_ids() TO anon, authenticated, service_role;

-- 1. One's own cards at any time; everybody's once the texts are open.
ALTER POLICY "Participants can view cards" ON public.retro_cards
  USING (author_id = (SELECT auth.uid()) AND retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Team members can view cards" ON public.retro_cards
  USING (retro_id IN (SELECT public.my_open_retro_ids()));

-- 2 and 3. Taking the right for the whole table also takes any for single columns. The
--    change feed leaves out columns its listener may not read.
REVOKE SELECT, UPDATE ON public.retro_cards FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, retro_id, column_name, group_id, author_revealed, created_at)
  ON public.retro_cards TO anon, authenticated;
GRANT UPDATE (content, column_name, group_id, author_revealed)
  ON public.retro_cards TO anon, authenticated;

COMMIT;
