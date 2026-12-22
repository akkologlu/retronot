-- Undoes 063 on a database built from 001-028: the rule of 013, word for word.
-- It brings the lost group changes back, so use it only if 063 itself causes harm.
-- If 064 is in place, undo that one first.
-- On a database built from 029 there is nothing to undo: 063 did not change the rule there.
ALTER POLICY "Participants can view groups" ON public.retro_groups
  USING (
    EXISTS (
      SELECT 1 FROM public.retro_participants
      WHERE retro_id = retro_groups.retro_id
      AND (user_id = auth.uid() OR guest_id::text = current_setting('request.headers')::json->>'x-guest-id')
    )
  );
