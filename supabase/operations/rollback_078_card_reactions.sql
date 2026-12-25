-- Undoes 078. DELETES every reaction on every card; they cannot be brought back. To keep
-- the totals, first save this:
--   SELECT card_id, reaction, count(*) FROM public.retro_card_reactions GROUP BY 1, 2;
--
-- Cards and votes stay as they are. Works with the application before and after 078: the
-- one after it hides the reactions. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.set_card_reaction(uuid, text, boolean);
DROP FUNCTION IF EXISTS public.card_reactions(uuid, uuid[]);
DROP TABLE IF EXISTS public.retro_card_reactions;
DROP SEQUENCE IF EXISTS public.retro_card_reactions_rev;

NOTIFY pgrst, 'reload schema';
COMMIT;
