-- Undoes 073: private channels for the participants of a retro.
--
-- Not while an application is live that uses private channels: without these
-- rules nobody can join one. That application then has no typing indicator and
-- does not know who is online; boards still follow the database, but slower.
-- So, in this order:
--   1. Dashboard > Realtime > Settings: turn "Allow public access" on again
--   2. publish the previous version of the application
--   3. this script, which is optional: the rules do not disturb that version
-- Nothing else changes. No data is touched. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Participants can listen to their retro" ON realtime.messages;
DROP POLICY IF EXISTS "Participants can send to their retro" ON realtime.messages;

COMMIT;
