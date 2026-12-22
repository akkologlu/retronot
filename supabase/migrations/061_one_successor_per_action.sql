-- An action item is carried over at most once.
--
-- Fails, and changes nothing, while historical duplicates exist (P-01 of
-- supabase/checks/994_action_item_review_preflight.sql). They are for a person
-- to settle: see docs/database-readiness.md, section 10. Nothing is deleted here.
CREATE UNIQUE INDEX action_items_one_successor
  ON public.action_items (carried_over_from)
  WHERE carried_over_from IS NOT NULL;
