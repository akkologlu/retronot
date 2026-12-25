-- A team can be deleted only while it has no retro.
--
-- Deleting a team took all its retros along, with every card, vote and action of
-- everybody, also in the middle of a meeting. No page offers it, but one request to
-- the API was enough. Running, finished and archived retros all keep their team now.
--
-- The foreign key from retros to teams refuses the deletion (RESTRICT instead of
-- CASCADE). It does so for everybody, also for an administrator, and also when a
-- retro is being created at the same moment: one of the two waits for the other,
-- and either the team stays with its new retro or the retro is refused. A rule
-- that looks for retros could not do that: it does not see one that is being saved.
--
-- Who may delete a team does not change. A database can have a rule "Owners can delete
-- teams" that no migration created; where it is, owners go on deleting teams without
-- retros. Where it is missing nobody can delete a team through the API, and that stays
-- so: creating the rule would give owners a right that they do not have there.
--
-- That a retro cannot be moved to another team is decided by 062 already, and no rule
-- lets anybody delete a retro through the API.
--
-- Changes no data. Works with the application before and after it. Needs 062. Safe to
-- repeat: once everything is there it takes no lock and changes nothing.
-- All or nothing, and nobody ever sees a state in between: both tables are locked while
-- it runs. It waits less than a second for requests that are being saved, so that it
-- gives up before the server would cancel one of them (deadlock_timeout, 1 s). Then
-- nothing was changed and it can be run again.
-- Before: supabase/checks/984_team_deletion_preflight.sql
-- Undo:   supabase/operations/rollback_081_team_deletion.sql
BEGIN;
SET LOCAL lock_timeout = '800ms';
SET LOCAL search_path = ''; -- names of functions in rules are then always written in full

DO $$
DECLARE
  v_key pg_constraint;
  v_keys integer;
  v_unknown text;
BEGIN
  IF to_regclass('public.teams') IS NULL OR to_regclass('public.retros') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: there is no table teams or retros';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.retros') AND conname = 'retros_team_id_fkey' AND confdeltype = 'r') THEN
    LOCK TABLE public.teams, public.retros IN ACCESS EXCLUSIVE MODE;
  END IF;

  -- If something has to change, nobody else can change anything from here on.
  SELECT count(*) INTO v_keys FROM pg_constraint
  WHERE contype = 'f' AND conrelid = 'public.retros'::regclass AND confrelid = 'public.teams'::regclass;
  SELECT c.* INTO v_key FROM pg_constraint c
  WHERE c.contype = 'f' AND c.conrelid = 'public.retros'::regclass AND c.confrelid = 'public.teams'::regclass
    AND c.conname = 'retros_team_id_fkey'
    AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.retros'::regclass AND attname = 'team_id')]
    AND c.confkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.teams'::regclass AND attname = 'id')]
    AND c.confdeltype IN ('c', 'r') AND c.confupdtype = 'a' AND c.confmatchtype = 's' AND c.convalidated AND NOT c.condeferrable;
  IF v_keys <> 1 OR v_key.oid IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: the foreign key from retros to teams is not the one this migration knows';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('public.teams'::regclass, 'public.retros'::regclass) AND NOT relrowsecurity) THEN
    RAISE EXCEPTION 'Nothing was changed: row level security is off for teams or retros';
  END IF;

  -- Without it, a retro could be moved out of a team first.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                 WHERE t.tgrelid = 'public.retros'::regclass AND t.tgname = 'guard_action_review' AND t.tgenabled IN ('O', 'A')
                   AND p.prosrc LIKE '%NEW.team_id IS DISTINCT FROM OLD.team_id%') THEN
    RAISE EXCEPTION 'Nothing was changed: migration 062 has to be in place first';
  END IF;

  -- Rules add up, and a trigger can do anything. The rule for owners may be there or not.
  SELECT string_agg(x.what, ', ' ORDER BY x.what) INTO v_unknown FROM (
    SELECT 'rule ' || p.polname || ' on ' || c.relname AS what
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE p.polrelid IN ('public.teams'::regclass, 'public.retros'::regclass) AND p.polcmd IN ('d', '*')
      AND NOT (p.polrelid = 'public.teams'::regclass AND p.polname = 'Owners can delete teams' AND p.polcmd = 'd' AND p.polpermissive
               AND p.polroles = '{0}' AND pg_get_expr(p.polqual, p.polrelid) = '(owner_id = auth.uid())')
    UNION ALL
    SELECT 'trigger ' || t.tgname || ' on teams' FROM pg_trigger t
    WHERE t.tgrelid = 'public.teams'::regclass AND NOT t.tgisinternal AND t.tgtype::integer & 40 <> 0 -- DELETE, TRUNCATE
  ) x;
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was changed: unknown or different: %', v_unknown;
  END IF;

  -- One statement, so the retros are never without a foreign key. It keeps its name.
  IF v_key.confdeltype = 'c' THEN
    ALTER TABLE public.retros
      DROP CONSTRAINT retros_team_id_fkey,
      ADD CONSTRAINT retros_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams (id) ON DELETE RESTRICT;
  END IF;
END $$;

COMMIT;
