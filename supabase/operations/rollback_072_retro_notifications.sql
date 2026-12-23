-- Undoes 072: notifications for new retrospectives.
--
-- To only stop them, this is not needed. One line does it, keeps what people
-- chose, and takes effect at once:   DELETE FROM public.push_sender;
--
-- This script removes the feature from the database. It deletes the saved
-- browsers and the choices people made about notifications; everybody would have
-- to turn them on again. Teams, retros, cards and accounts are not touched.
-- Take PUSH_SENDER_SECRET out of the application first: without it the
-- application hides everything about notifications.
-- The daily job goes too. The extension pg_cron stays: other jobs may use it.
-- Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-inactive-push-subscriptions';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.claim_retro_notification(text, uuid);
DROP FUNCTION IF EXISTS public.claim_test_notification(text, text);
DROP FUNCTION IF EXISTS public.drop_push_subscriptions(text, uuid[]);
DROP FUNCTION IF EXISTS public.assert_push_sender(text);
DROP FUNCTION IF EXISTS public.save_push_subscription(text, text, text);
DROP FUNCTION IF EXISTS public.remove_push_subscription(text, text, text);
DROP FUNCTION IF EXISTS public.delete_inactive_push_subscriptions();
DROP FUNCTION IF EXISTS public.is_push_endpoint(text);
DROP TABLE IF EXISTS public.push_sender;
DROP TABLE IF EXISTS public.retro_notifications;
DROP TABLE IF EXISTS public.team_notification_mutes;
DROP TABLE IF EXISTS public.notification_settings;
DROP TABLE IF EXISTS public.push_subscriptions;

COMMIT;

NOTIFY pgrst, 'reload schema';
