-- Undoes 080. Deletes no data: moods, polls, reactions and designs stay as they are.
-- The application that asks this function hides the check-in, the reactions and the polls
-- without it; the one from before them takes no notice. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.playful_state(uuid, text[], uuid[]);
DROP FUNCTION IF EXISTS public.playful_offers();

NOTIFY pgrst, 'reload schema';
COMMIT;
