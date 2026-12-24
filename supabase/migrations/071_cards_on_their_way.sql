-- A card that was sent while people wrote is saved, even if writing ends
-- before it arrives.
--
-- Until now it had to arrive before the phase changed: whoever pressed Enter
-- just before the moderator went on got their text back instead of a card.
-- Now cards are also taken during the first 15 seconds of grouping. The others
-- see such a card on the grouping board as soon as it is saved.
--
-- phase_started_at comes from the clock of the application, which may be a little
-- ahead of this one: hence the 5 seconds. Going back from voting to grouping
-- opens the same 15 seconds; no page offers to write a card there.
-- Nothing else changes: only participants, only as themselves (069). Edits were
-- never tied to the phase.
--
-- Changes no data. Works with every version of the application. Safe to repeat.
-- Undo: supabase/operations/rollback_071_cards_on_their_way.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "Participants can create cards" ON public.retro_cards
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.retro_participants rp
      WHERE rp.retro_id = retro_cards.retro_id AND rp.user_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.retros r
      WHERE r.id = retro_cards.retro_id
        AND (r.phase = 'write'
             OR r.phase = 'group' AND r.phase_started_at BETWEEN now() - interval '15 seconds' AND now() + interval '5 seconds')
    )
  );

COMMIT;
