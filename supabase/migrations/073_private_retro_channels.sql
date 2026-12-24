-- The live channel of a retrospective is for its participants.
--
-- Realtime asks the rules on realtime.messages who may join a private channel,
-- listen to it and send to it: once when somebody joins, and again whenever that
-- connection brings a new login token. A retro has one channel, retro:<id>, for
-- typing, announcements and who is online. Both rules look the caller up in
-- retro_participants: knowing the address of a retro is not enough, and neither
-- is being in its team.
--
-- Only adds two rules to realtime.messages: no table, function or data changes.
-- Rows of the database (Postgres Changes) keep following the rules of their own
-- tables. Applications that still use public channels are not affected.
-- Needs 064 (my_retro_ids). Safe to repeat.
-- Before: supabase/checks/988_private_channels_preflight.sql
-- Undo:   supabase/operations/rollback_073_private_channels.sql, only after the
--         application that uses private channels is gone (docs/realtime-access.md)
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  others text;
BEGIN
  IF to_regclass('realtime.messages') IS NULL OR to_regprocedure('realtime.topic()') IS NULL
     OR to_regprocedure('public.my_retro_ids()') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: the schema this migration builds on is not complete';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('realtime.messages')) THEN
    RAISE EXCEPTION 'Nothing was changed: row level security is off on realtime.messages';
  END IF;
  -- Rules add up: another one could let more people in than these two.
  SELECT string_agg(polname, ', ' ORDER BY polname) INTO others FROM pg_policy
  WHERE polrelid = to_regclass('realtime.messages')
    AND polname NOT IN ('Participants can listen to their retro', 'Participants can send to their retro');
  IF others IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was changed: realtime.messages already has other rules: %', others;
  END IF;
END $$;

DROP POLICY IF EXISTS "Participants can listen to their retro" ON realtime.messages;
CREATE POLICY "Participants can listen to their retro" ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    extension IN ('broadcast', 'presence')
    AND (SELECT realtime.topic()) IN (SELECT 'retro:' || id FROM public.my_retro_ids() AS id)
  );

DROP POLICY IF EXISTS "Participants can send to their retro" ON realtime.messages;
CREATE POLICY "Participants can send to their retro" ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    extension IN ('broadcast', 'presence')
    AND (SELECT realtime.topic()) IN (SELECT 'retro:' || id FROM public.my_retro_ids() AS id)
  );

COMMIT;
