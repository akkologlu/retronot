-- Undoes 069: its guard and its reading function go. Changes no data. Safe to
-- repeat.
--
-- Anybody in a retro can then reveal, take over, rewrite and delete the cards of
-- others again, so use it only if 069 refuses something the application has to do.
-- Not possible any more once an application that reads through board_cards() is
-- live: go back to an earlier version of the application first.
-- Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS protect_card_owner ON public.retro_cards;
DROP FUNCTION IF EXISTS public.protect_card_owner();
DROP FUNCTION IF EXISTS public.board_cards(uuid);

COMMIT;
