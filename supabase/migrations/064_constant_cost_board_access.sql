-- Reading a board and voting no longer get slower with every retro ever held.
--
-- The rules below look up the caller's retros in retro_participants and retros.
-- Those tables have rules of their own, which call a function for every row, so
-- each check went through all participants and retros in the database. Measured
-- with 1,020 participants: 45 ms to read the votes of one board or to save one
-- vote, and 12 ms per changed card for EACH listener of the change feed.
--
-- The three functions return the same retros and participants, but read them
-- directly, through an index and once per statement. They only ever answer
-- about the caller, with ids the caller can read anyway. Who may see or change
-- what stays the same.
--
-- Needs 058 and 063 only. Independent of 059 to 062 (PR #20). Safe to repeat.
-- A database built from 029 lacks some of these rules (RN-031): there this file
-- stops with an error and changes nothing.
-- Undo: supabase/operations/rollback_064_board_access.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.my_retro_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT rp.retro_id FROM public.retro_participants rp WHERE rp.user_id = (SELECT auth.uid()) $$;

CREATE OR REPLACE FUNCTION public.my_participant_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT rp.id FROM public.retro_participants rp WHERE rp.user_id = (SELECT auth.uid()) $$;

CREATE OR REPLACE FUNCTION public.my_team_retro_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT r.id FROM public.team_members tm JOIN public.retros r ON r.team_id = tm.team_id
      WHERE tm.user_id = (SELECT auth.uid()) $$;

-- anon keeps EXECUTE: the rules apply to it too, and it must get no rows, as before, not an error.
REVOKE ALL ON FUNCTION public.my_retro_ids(), public.my_participant_ids(), public.my_team_retro_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_retro_ids(), public.my_participant_ids(), public.my_team_retro_ids()
  TO anon, authenticated, service_role;

-- Reading
ALTER POLICY "Participants can view groups" ON public.retro_groups
  USING (retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Participants can view votes" ON public.retro_votes
  USING (retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Participants can view cards" ON public.retro_cards
  USING (retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Team members can view cards" ON public.retro_cards
  USING (retro_id IN (SELECT public.my_team_retro_ids()));
ALTER POLICY "Participants can view action items" ON public.action_items
  USING (retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Team members can view action items" ON public.action_items
  USING (retro_id IN (SELECT public.my_team_retro_ids()));

-- Voting: with a participant entry of one's own, as before.
ALTER POLICY "Participants can vote" ON public.retro_votes
  WITH CHECK (participant_id IN (SELECT public.my_participant_ids()));
ALTER POLICY "Participants can retract votes" ON public.retro_votes
  USING (participant_id IN (SELECT public.my_participant_ids()));

COMMIT;
