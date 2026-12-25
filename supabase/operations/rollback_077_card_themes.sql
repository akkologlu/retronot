-- Undoes 077. DELETES the design of every card; the cards and their texts stay. To keep
-- the designs, first save this:
--   SELECT id, theme FROM public.retro_cards WHERE theme <> 'classic';
--
-- First undo the application: the one that knows designs sends one with a new card only if
-- somebody chose it, and tries again without it, but a design that is changed is refused.
-- Works with both otherwise: without board_cards_themed() it reads board_cards(). Leaves
-- everything of 070, 074 and 075 as it is, in whichever order they were applied. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.set_card_theme(uuid, text);
DROP FUNCTION IF EXISTS public.board_cards_themed(uuid);
ALTER TABLE public.retro_cards DROP COLUMN IF EXISTS theme;

NOTIFY pgrst, 'reload schema';
COMMIT;
