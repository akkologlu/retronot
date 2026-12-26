-- Undoes 081: puts back exactly what was there before it. Changes no data. Safe to repeat.
--
-- Use it only if the foreign key of 081 refuses something that has to be possible.
-- Whoever only wants to remove one team with its retros does not need it: delete the
-- retros first, in the SQL editor, after a backup.
--
-- THIS OPENS THE OLD GAP AGAIN: deleting a team takes all its retros along, with every
-- card, vote and action. That cannot be brought back. Where the rule "Owners can delete
-- teams" exists, one request of an owner to the API is enough.
--
-- 081 did not change who may delete a team, so this file does not either. To undo 081
-- and still keep owners from deleting teams with retros, take that right away for the
-- time being, BEFORE running this file. It takes a right that owners have today:
--   DROP POLICY "Owners can delete teams" ON public.teams;
-- and to give it back, after 081 was applied again:
--   CREATE POLICY "Owners can delete teams" ON public.teams FOR DELETE USING (owner_id = auth.uid());
--
-- 081 can be applied again at any time, with or without that rule.
-- Waits less than a second for requests that are being saved. If that is not enough,
-- nothing was changed and it can be run again.
BEGIN;
SET LOCAL lock_timeout = '800ms';

DO $$
DECLARE
  v_action "char";
BEGIN
  SELECT confdeltype INTO v_action FROM pg_constraint
  WHERE conrelid = to_regclass('public.retros') AND confrelid = to_regclass('public.teams') AND contype = 'f' AND conname = 'retros_team_id_fkey';
  IF v_action IS NULL OR v_action NOT IN ('c', 'r') THEN
    RAISE EXCEPTION 'Nothing was changed: the foreign key from retros to teams is not the one of 081';
  END IF;

  IF v_action = 'r' THEN
    LOCK TABLE public.teams, public.retros IN ACCESS EXCLUSIVE MODE;
    ALTER TABLE public.retros
      DROP CONSTRAINT retros_team_id_fkey,
      ADD CONSTRAINT retros_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams (id) ON DELETE CASCADE;
  END IF;
END $$;

COMMIT;
