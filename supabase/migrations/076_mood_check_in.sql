-- "How did this sprint feel?" in the lobby: answered by who wants to, not shown to the others.
--
-- 1. While the retro is in its lobby everybody who takes part can give, change or
--    take back one answer. They get their own answer back, and everybody learns how
--    many have answered. Moderating makes no difference.
-- 2. How the answers are distributed is published once: when the lobby closes. Each
--    change of a distribution that is shown live tells what the last person answered.
-- 3. At that moment only the totals are kept, and only of three answers or more. The
--    single answers are deleted: from then on nobody can look them up, not even in
--    the database. A retro never goes back to its lobby (068), so this happens once.
-- 4. Many a lobby is never started. So an answer counts for 22 to 23 hours and is then
--    treated as if it was not there, in every read and in the totals. A job deletes
--    such answers at every full hour, whether or not anybody has the page open: at the
--    latest 23 hours after they were given, and within 24 if one run is missed. Whoever
--    is still in the lobby can answer again.
--
-- Adds two tables that nobody can read or write through the API, four functions, a
-- trigger and a job of pg_cron, as in 072. Changes no existing row, rule or function.
-- Works with the application before and after it. Needs 074. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/985_engagement_preflight.sql
-- Undo:   supabase/operations/rollback_076_mood_check_in.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migration 074 has to be in place first';
  END IF;
END $$;

-- When an answer was given is not kept: together with who is online it would tell who
-- answered what. Only the full hour in which it ends is, the same for all of that hour.
CREATE TABLE IF NOT EXISTS public.retro_moods (
  retro_id uuid NOT NULL REFERENCES public.retros(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  mood text NOT NULL CONSTRAINT retro_moods_known
    CHECK (mood IN ('amazing', 'happy', 'good', 'neutral', 'tired', 'frustrated', 'overwhelmed', 'sad')),
  expires_at timestamptz NOT NULL DEFAULT date_trunc('hour', clock_timestamp(), 'UTC') + interval '23 hours',
  PRIMARY KEY (retro_id, user_id)
);

-- counts: the number of answers for each mood that was given; NULL below three answers.
CREATE TABLE IF NOT EXISTS public.retro_mood_results (
  retro_id uuid PRIMARY KEY REFERENCES public.retros(id) ON DELETE CASCADE,
  answered integer NOT NULL,
  counts jsonb,
  CONSTRAINT retro_mood_results_threshold CHECK (counts IS NULL OR answered >= 3)
);

ALTER TABLE public.retro_moods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retro_mood_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_moods, public.retro_mood_results FROM PUBLIC, anon, authenticated;

-- What the caller may know: {open, mine, answered, counts}. NULL for everybody who does
-- not take part.
CREATE OR REPLACE FUNCTION public.retro_mood(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN r.phase = 'lobby'
    THEN jsonb_build_object(
      'open', r.archived_at IS NULL,
      'mine', (SELECT m.mood FROM public.retro_moods m
               WHERE m.retro_id = r.id AND m.user_id = auth.uid() AND m.expires_at > now()),
      'answered', (SELECT count(*) FROM public.retro_moods m
                   WHERE m.retro_id = r.id AND m.expires_at > now() AND public.takes_part_in_retro(r.id, m.user_id)),
      'counts', NULL)
    ELSE jsonb_build_object(
      'open', false,
      'mine', NULL,
      'answered', COALESCE((SELECT x.answered FROM public.retro_mood_results x WHERE x.retro_id = r.id), 0),
      'counts', (SELECT x.counts FROM public.retro_mood_results x WHERE x.retro_id = r.id AND x.answered >= 3))
    END
  FROM public.retros r
  WHERE r.id = p_retro_id AND public.takes_part_in_retro(r.id, auth.uid())
$$;

-- Gives, changes or, with NULL, takes back the caller's answer. Repeating it changes
-- nothing, not even how long it is kept; one that has ended can be given anew.
CREATE OR REPLACE FUNCTION public.set_retro_mood(p_retro_id uuid, p_mood text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;
  -- FOR SHARE, as for votes (068): an answer waits for a phase change that is being
  -- saved, and the change waits for the answer. So the totals have every answer.
  PERFORM 1 FROM public.retros r
  WHERE r.id = p_retro_id AND r.phase = 'lobby' AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The check-in is over' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  -- Asked again: the membership may have ended while this waited.
  IF NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;

  IF p_mood IS NULL THEN
    DELETE FROM public.retro_moods WHERE retro_id = p_retro_id AND user_id = auth.uid();
  ELSE
    INSERT INTO public.retro_moods AS m (retro_id, user_id, mood) VALUES (p_retro_id, auth.uid(), p_mood)
    ON CONFLICT (retro_id, user_id) DO UPDATE SET mood = EXCLUDED.mood, expires_at = EXCLUDED.expires_at
      WHERE m.mood <> EXCLUDED.mood OR m.expires_at <= clock_timestamp();
  END IF;
  RETURN public.retro_mood(p_retro_id);
END;
$$;

-- Keeps the totals and deletes the answers. Of people who still take part: whoever was
-- removed meanwhile does not count, and neither does an answer that has ended. Later removals change nothing any more, so nobody's
-- answer can be found by comparing the totals before and after.
CREATE OR REPLACE FUNCTION public.close_mood_check_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.phase IS DISTINCT FROM 'lobby' OR NEW.phase IS NOT DISTINCT FROM 'lobby' THEN
    RETURN NULL;
  END IF;
  WITH gone AS (
    DELETE FROM public.retro_moods WHERE retro_id = NEW.id RETURNING user_id, mood, expires_at
  ), counted AS (
    SELECT g.mood, count(*) AS n FROM gone g
    WHERE g.expires_at > clock_timestamp() AND public.takes_part_in_retro(NEW.id, g.user_id) GROUP BY g.mood
  )
  INSERT INTO public.retro_mood_results (retro_id, answered, counts)
  SELECT NEW.id, sum(c.n), CASE WHEN sum(c.n) >= 3 THEN jsonb_object_agg(c.mood, c.n) END
  FROM counted c HAVING count(*) > 0
  ON CONFLICT (retro_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- An extra must never keep a retro from starting. Without totals nothing is shown.
  RAISE WARNING 'The mood check-in of this retro could not be closed: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER close_mood_check_in
  AFTER UPDATE OF phase ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.close_mood_check_in();

-- For the job below. An answer that is being changed or counted at this moment is passed
-- over: so this never waits for a request, and none waits long for this.
CREATE OR REPLACE FUNCTION public.delete_expired_moods()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH expired AS (
    SELECT m.retro_id, m.user_id FROM public.retro_moods m WHERE m.expires_at <= now() FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.retro_moods m USING expired e WHERE m.retro_id = e.retro_id AND m.user_id = e.user_id RETURNING 1
  )
  SELECT count(*) FROM gone
$$;

REVOKE ALL ON FUNCTION public.retro_mood(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_retro_mood(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retro_mood(uuid), public.set_retro_mood(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.close_mood_check_in(), public.delete_expired_moods() FROM PUBLIC, anon, authenticated;

-- Scheduling a name again replaces its job.
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NULL THEN
    CREATE EXTENSION pg_cron;
  END IF;
  PERFORM cron.schedule('delete-expired-moods', '0 * * * *', 'SELECT public.delete_expired_moods()');
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
