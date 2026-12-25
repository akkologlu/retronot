-- Undoes 079. DELETES every poll with its question, answers and results; they cannot be
-- brought back. To keep the results, first save this:
--   SELECT retro_id, question, options, answered, counts FROM public.retro_polls WHERE closed_at IS NOT NULL;
--
-- Changes nothing else. Works with the application before and after 079: the one after it
-- hides the polls. The hourly job goes too; pg_cron stays, other jobs use it. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-expired-poll-answers';
  END IF;
END $$;
DROP TRIGGER IF EXISTS close_polls_with_retro ON public.retros;
DROP FUNCTION IF EXISTS public.close_polls_with_retro();
DROP FUNCTION IF EXISTS public.answer_poll(uuid, integer);
DROP FUNCTION IF EXISTS public.close_poll(uuid);
DROP FUNCTION IF EXISTS public.start_poll(uuid, uuid, text, text[]);
DROP FUNCTION IF EXISTS public.hold_moderated_retro(uuid);
DROP FUNCTION IF EXISTS public.finish_poll(uuid);
DROP FUNCTION IF EXISTS public.polls_of_retro(uuid);
DROP FUNCTION IF EXISTS public.delete_expired_poll_answers();
DROP TABLE IF EXISTS public.retro_poll_answers;
DROP TABLE IF EXISTS public.retro_polls;
DROP FUNCTION IF EXISTS public.poll_options_are_valid(text[]);

NOTIFY pgrst, 'reload schema';
COMMIT;
