-- Undoes migration 070: the table and the change feed give everybody in the team
-- every text and every author again, as migration 064 left them.
--
-- Deletes nothing and changes no data. Works with the application that reads
-- through board_cards() and with the one before it. Leaves 069 in place.
-- Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "Participants can view cards" ON public.retro_cards
  USING (retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Team members can view cards" ON public.retro_cards
  USING (retro_id IN (SELECT public.my_team_retro_ids()));

-- Taking the right for the whole table also takes the ones for single columns.
REVOKE SELECT, UPDATE ON public.retro_cards FROM anon, authenticated;
GRANT SELECT, UPDATE ON public.retro_cards TO anon, authenticated;

DROP FUNCTION IF EXISTS public.my_open_retro_ids();

COMMIT;
