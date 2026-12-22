-- Group changes reach the other participants at once again.
--
-- The rule for reading groups (013) read the setting "request.headers" without
-- saying that it may be missing. The API always sets it; Supabase Realtime,
-- which checks the same rule for every change and every listener, never does.
-- So each new or renamed group stopped the change feed with
--   unrecognized configuration parameter "request.headers"
-- and every change in that batch, groups or not, was lost to all clients until
-- their next safety poll, up to 20 seconds later.
--
-- The new rule is the one retro_cards, retro_votes and action_items already
-- use, and the one a database built from 029 has: the caller takes part in the
-- retro. It gives nobody more than before. The part that is gone compared a
-- guest id sent as a header; the application never sends one.
--
-- Independent of every other migration after 058, and safe to repeat. Numbers
-- 059 to 062 belong to PR #20; this file may run before or after them.
-- Undo: supabase/operations/rollback_063_group_changes.sql
ALTER POLICY "Participants can view groups" ON public.retro_groups
  USING (
    EXISTS (
      SELECT 1 FROM public.retro_participants rp
      WHERE rp.retro_id = retro_groups.retro_id
        AND rp.user_id = auth.uid()
    )
  );
