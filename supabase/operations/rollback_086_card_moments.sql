-- Undoes 086. DELETES the effects, stickers and labels of cards and every "Same here"; the
-- cards, their texts and their designs stay. To keep them, first save this:
--   SELECT id, effect, sticker, kind FROM public.retro_cards WHERE (effect, sticker, kind) <> ('none', 'none', 'normal');
--   SELECT card_id, user_id FROM public.retro_card_same;
--
-- First undo the application. The one that knows looks reads and saves cards without them
-- when these functions are missing. Undo 089 and 090 before this, if they were applied.
-- Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS take_shown_authors_off ON public.retros;
DROP FUNCTION IF EXISTS public.take_shown_authors_off();
DROP FUNCTION IF EXISTS public.reveal_myself(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.publish_same_here(uuid);
DROP FUNCTION IF EXISTS public.set_same_here(uuid, boolean);
DROP FUNCTION IF EXISTS public.save_card(uuid, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.board_cards_styled(uuid);
DROP TABLE IF EXISTS public.retro_card_same;
DROP SEQUENCE IF EXISTS public.retro_signals_rev;
ALTER TABLE public.retro_cards
  DROP COLUMN IF EXISTS effect, DROP COLUMN IF EXISTS sticker, DROP COLUMN IF EXISTS kind,
  DROP COLUMN IF EXISTS same_here, DROP COLUMN IF EXISTS same_rev, DROP COLUMN IF EXISTS shown_author;
-- As before 086: a card is added with a right to the whole table, and the rules decide.
REVOKE INSERT ON public.retro_cards FROM anon, authenticated; -- also takes the rights to single columns
GRANT INSERT ON public.retro_cards TO anon, authenticated;
-- playful_offers() stays: it names only what is there.

NOTIFY pgrst, 'reload schema';
COMMIT;
