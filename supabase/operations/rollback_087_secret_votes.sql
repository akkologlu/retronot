-- Undoes 087: everybody who takes part reads every vote again, also while the retro votes,
-- and the moderator's page chooses the first topic. Changes no data. Works with the
-- application before and after it; the one after it goes on showing only one's own votes
-- during voting. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS set_first_topic ON public.retros;
DROP FUNCTION IF EXISTS public.set_first_topic();
DROP FUNCTION IF EXISTS public.first_topic(uuid);
ALTER POLICY "Participants can view votes" ON public.retro_votes
  USING (retro_id IN (SELECT public.my_retro_ids()));
DROP FUNCTION IF EXISTS public.my_counted_retro_ids();

NOTIFY pgrst, 'reload schema';
COMMIT;
