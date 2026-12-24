-- Undoes 071: cards are taken only while the retro is in writing, as in 051.
-- Changes no data. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "Participants can create cards" ON public.retro_cards
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.retro_participants rp
      WHERE rp.retro_id = retro_cards.retro_id AND rp.user_id = auth.uid()
    )
    AND (SELECT phase FROM public.retros WHERE id = retro_cards.retro_id) = 'write'
  );

COMMIT;
