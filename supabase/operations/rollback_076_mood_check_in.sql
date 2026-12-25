-- Undoes 076. DELETES every answer of open check-ins and every published result; they
-- cannot be brought back. To keep the results, first save this:
--   SELECT * FROM public.retro_mood_results;
--
-- Changes nothing else. Works with the application before and after 076: the one after it
-- hides the check-in. If only the check-in should disappear, it is enough to undo the
-- application. The hourly job goes too; pg_cron stays, other jobs use it. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-expired-moods';
  END IF;
END $$;
DROP TRIGGER IF EXISTS close_mood_check_in ON public.retros;
DROP FUNCTION IF EXISTS public.close_mood_check_in();
DROP FUNCTION IF EXISTS public.set_retro_mood(uuid, text);
DROP FUNCTION IF EXISTS public.retro_mood(uuid);
DROP FUNCTION IF EXISTS public.delete_expired_moods();
DROP TABLE IF EXISTS public.retro_moods;
DROP TABLE IF EXISTS public.retro_mood_results;

NOTIFY pgrst, 'reload schema';
COMMIT;
