-- Undoes 088: an action gets its person only when it is added. Actions that were taken
-- stay with whoever took them. The application no longer offers the button once this
-- database does not name it. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.volunteer_for_action(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
