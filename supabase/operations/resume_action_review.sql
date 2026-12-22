-- Ends the pause of pause_action_review.sql. Can be repeated.
--
-- Run it only when every running instance of the application is the one that uses
-- resolve_previous_action_item(). The database cannot see that. It does check its
-- own side, and stays paused if any part of 059-062 is missing or switched off.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.action_items IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.retros IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF to_regprocedure('public.resolve_previous_action_item(uuid, uuid, text)') IS NULL THEN
    RAISE EXCEPTION 'Not resumed: resolve_previous_action_item (059) is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_index
                 WHERE indexrelid = to_regclass('public.action_items_one_successor') AND indisunique AND indisvalid) THEN
    RAISE EXCEPTION 'Not resumed: the unique index action_items_one_successor (061) is missing';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
      WHERE tgenabled IN ('O', 'A')
        AND (tgrelid, tgname) IN (('public.action_items'::regclass, 'guard_action_item_resolution'),
                                  ('public.retros'::regclass, 'guard_action_review'))) <> 2 THEN
    RAISE EXCEPTION 'Not resumed: a guard trigger of 062 is missing or disabled';
  END IF;
END $$;

DROP TRIGGER IF EXISTS action_review_paused ON public.action_items;
DROP TRIGGER IF EXISTS action_review_paused ON public.retros;
DROP FUNCTION IF EXISTS public.action_review_paused();
DROP FUNCTION IF EXISTS public.action_item_review_paused();
COMMIT;
