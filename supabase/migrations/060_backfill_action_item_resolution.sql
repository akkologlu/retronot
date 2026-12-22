-- Records which actions earlier retros carried over, where that is proven.
--
-- One category only: the action is not completed, has exactly one successor in
-- another retro of the same team, the review of that retro is intact and says
-- "carried", and no other review says anything else ("carried" according to
-- action_review_evidence(), 059). Everything else is left alone and reported by
-- supabase/checks/994_action_item_review_preflight.sql. In particular nothing is
-- marked as dropped: the only record of that is JSON that team members could
-- edit, so a person has to approve it.
--
-- Safe to repeat: it only fills resolution where it is NULL.
UPDATE public.action_items a
SET resolution = 'carried', resolved_at = successor.created_at
FROM public.action_items successor
WHERE successor.carried_over_from = a.id
  AND a.resolution IS NULL
  AND public.action_review_evidence(a.id) = 'carried';
