-- Quick polls: the moderator asks, everybody answers once, nobody is shown who said what.
--
-- 1. Whoever moderates the retro at that moment starts and closes polls, from the
--    review to the discussion. There is one open poll in a retro at most: an index sees
--    to that, however many requests arrive together.
-- 2. Whoever takes part gives one answer and can change it while the poll is open.
--    Until then everybody learns only how many have answered.
-- 3. Closing keeps the totals and deletes the single answers, as for the check-in (076).
--    Below three answers there are no totals, only their number.
-- 4. A poll that is still open when the retro is finished or archived is closed with it.
--    Polls never change the phase.
-- 5. A poll may also be forgotten. Its answers end and are deleted like those of the
--    check-in: they count for 22 to 23 hours, and a job deletes them at every full hour.
--    The poll itself stays open, takes new answers, and can be closed as always.
--
-- Adds two tables that nobody can read or write through the API, nine functions, a
-- trigger and a job. Changes nothing that exists. Works with the application before and after it.
-- Needs 074. Safe to repeat.
-- Before: supabase/checks/985_engagement_preflight.sql
-- Undo:   supabase/operations/rollback_079_quick_polls.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migration 074 has to be in place first';
  END IF;
END $$;

-- Whether these are 2 to 6 different, non-empty options of at most 80 characters.
CREATE OR REPLACE FUNCTION public.poll_options_are_valid(p_options text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_ndims(p_options) = 1 AND count(*) BETWEEN 2 AND 6
    AND count(DISTINCT lower(o)) = count(*) AND bool_and(o = btrim(o) AND char_length(o) BETWEEN 1 AND 80), false)
  FROM unnest(p_options) AS o
$$;

-- counts[n]: how many chose options[n]; NULL while the poll is open and below three answers.
CREATE TABLE IF NOT EXISTS public.retro_polls (
  id uuid PRIMARY KEY,
  retro_id uuid NOT NULL REFERENCES public.retros(id) ON DELETE CASCADE,
  position integer GENERATED ALWAYS AS IDENTITY,
  question text NOT NULL CHECK (question = btrim(question) AND char_length(question) BETWEEN 1 AND 200),
  options text[] NOT NULL CHECK (public.poll_options_are_valid(options)),
  closed_at timestamptz,
  answered integer,
  counts integer[],
  CONSTRAINT retro_polls_threshold CHECK (counts IS NULL OR closed_at IS NOT NULL AND answered >= 3)
);
CREATE UNIQUE INDEX IF NOT EXISTS retro_polls_one_open ON public.retro_polls (retro_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS retro_polls_retro ON public.retro_polls (retro_id, position);

-- Only the full hour in which an answer ends, for the same reason as in 076.
CREATE TABLE IF NOT EXISTS public.retro_poll_answers (
  poll_id uuid NOT NULL REFERENCES public.retro_polls(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  choice smallint NOT NULL CHECK (choice BETWEEN 1 AND 6),
  expires_at timestamptz NOT NULL DEFAULT date_trunc('hour', clock_timestamp(), 'UTC') + interval '23 hours',
  PRIMARY KEY (poll_id, user_id)
);

ALTER TABLE public.retro_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retro_poll_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_polls, public.retro_poll_answers FROM PUBLIC, anon, authenticated;

-- The polls of a retro, oldest first, as the caller may know them.
CREATE OR REPLACE FUNCTION public.polls_of_retro(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id, 'question', p.question, 'options', to_jsonb(p.options), 'open', p.closed_at IS NULL,
      'answered', CASE WHEN p.closed_at IS NULL
        THEN (SELECT count(*) FROM public.retro_poll_answers a
              WHERE a.poll_id = p.id AND a.expires_at > now() AND public.takes_part_in_retro(p.retro_id, a.user_id))
        ELSE p.answered END,
      'mine', CASE WHEN p.closed_at IS NULL
        THEN (SELECT a.choice FROM public.retro_poll_answers a
              WHERE a.poll_id = p.id AND a.user_id = auth.uid() AND a.expires_at > now()) END,
      'counts', CASE WHEN p.closed_at IS NOT NULL AND p.answered >= 3 THEN to_jsonb(p.counts) END
    ) ORDER BY p.position), '[]')
  FROM public.retro_polls p
  WHERE p.retro_id = p_retro_id AND public.takes_part_in_retro(p_retro_id, auth.uid())
$$;

-- For the functions below only. The caller holds the retro, always before the poll.
CREATE OR REPLACE FUNCTION public.finish_poll(p_poll_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_poll public.retro_polls;
  v_answered integer;
  v_counts integer[];
BEGIN
  -- Answers that are being saved hold the poll: this waits for them, and later ones see
  -- that it is closed.
  SELECT * INTO v_poll FROM public.retro_polls WHERE id = p_poll_id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  WITH counted AS (
    SELECT o.n, (SELECT count(*)::integer FROM public.retro_poll_answers a
                 WHERE a.poll_id = p_poll_id AND a.choice = o.n AND a.expires_at > clock_timestamp()
                   AND public.takes_part_in_retro(v_poll.retro_id, a.user_id)) AS votes
    FROM generate_series(1, cardinality(v_poll.options)) AS o(n)
  )
  SELECT sum(votes), array_agg(votes ORDER BY n) INTO v_answered, v_counts FROM counted;
  UPDATE public.retro_polls
  SET closed_at = now(), answered = v_answered, counts = CASE WHEN v_answered >= 3 THEN v_counts END
  WHERE id = p_poll_id;
  DELETE FROM public.retro_poll_answers WHERE poll_id = p_poll_id;
END;
$$;

-- Whether the caller moderates this retro and it is running. Holds it until the request
-- is saved, so that a handover or the end of the retro waits, or is waited for.
CREATE OR REPLACE FUNCTION public.hold_moderated_retro(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_moderator uuid;
  v_running boolean;
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(r.moderator_id, r.created_by), r.phase IN ('review', 'write', 'group', 'vote', 'discuss') AND r.archived_at IS NULL
  INTO v_moderator, v_running
  FROM public.retros r WHERE r.id = p_retro_id FOR SHARE;
  IF v_moderator IS DISTINCT FROM auth.uid() OR NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Only the moderator can do this' USING ERRCODE = '42501', HINT = 'moderator';
  END IF;
  IF v_running IS NOT TRUE THEN
    RAISE EXCEPTION 'Polls are closed in this phase' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
END;
$$;

-- p_poll_id is chosen by the page, so that a repeated request does not start a second one.
CREATE OR REPLACE FUNCTION public.start_poll(p_retro_id uuid, p_poll_id uuid, p_question text, p_options text[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.hold_moderated_retro(p_retro_id);
  IF EXISTS (SELECT 1 FROM public.retro_polls p WHERE p.id = p_poll_id AND p.retro_id = p_retro_id) THEN
    RETURN public.polls_of_retro(p_retro_id);
  END IF;
  IF (SELECT count(*) FROM public.retro_polls p WHERE p.retro_id = p_retro_id) >= 20 THEN
    RAISE EXCEPTION 'A retro can have up to 20 polls' USING ERRCODE = '23514', HINT = 'limit';
  END IF;
  BEGIN
    INSERT INTO public.retro_polls (id, retro_id, question, options)
    VALUES (p_poll_id, p_retro_id, btrim(p_question), (SELECT array_agg(btrim(o) ORDER BY n) FROM unnest(p_options) WITH ORDINALITY AS x(o, n)));
  EXCEPTION WHEN unique_violation THEN
    -- The same request, saved a moment ago. An id of another retro says nothing more.
    IF NOT EXISTS (SELECT 1 FROM public.retro_polls p WHERE p.id = p_poll_id AND p.retro_id = p_retro_id) THEN
      RAISE EXCEPTION 'Another poll is still open' USING ERRCODE = '23505', HINT = 'open';
    END IF;
  END;
  RETURN public.polls_of_retro(p_retro_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.close_poll(p_poll_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
BEGIN
  SELECT p.retro_id INTO v_retro_id FROM public.retro_polls p WHERE p.id = p_poll_id;
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Poll not found' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hold_moderated_retro(v_retro_id);
  PERFORM public.finish_poll(p_poll_id);
  RETURN public.polls_of_retro(v_retro_id);
END;
$$;

-- p_choice: 1 for the first option of this poll, and so on.
CREATE OR REPLACE FUNCTION public.answer_poll(p_poll_id uuid, p_choice integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_options integer;
BEGIN
  SELECT p.retro_id INTO v_retro_id FROM public.retro_polls p WHERE p.id = p_poll_id;
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Poll not found' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase IN ('review', 'write', 'group', 'vote', 'discuss') AND r.archived_at IS NULL
  FOR SHARE;
  IF FOUND THEN
    SELECT cardinality(p.options) INTO v_options FROM public.retro_polls p
    WHERE p.id = p_poll_id AND p.closed_at IS NULL FOR SHARE;
  END IF;
  IF v_options IS NULL THEN
    RAISE EXCEPTION 'This poll is closed' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Poll not found' USING ERRCODE = '42501';
  END IF;
  IF (p_choice BETWEEN 1 AND v_options) IS NOT TRUE THEN
    RAISE EXCEPTION 'This is not an option of the poll' USING ERRCODE = '22023';
  END IF;

  -- As in 076: the same answer again keeps its end, another one or one that has ended starts anew.
  INSERT INTO public.retro_poll_answers AS a (poll_id, user_id, choice) VALUES (p_poll_id, auth.uid(), p_choice)
  ON CONFLICT (poll_id, user_id) DO UPDATE SET choice = EXCLUDED.choice, expires_at = EXCLUDED.expires_at
    WHERE a.choice <> EXCLUDED.choice OR a.expires_at <= clock_timestamp();
  RETURN public.polls_of_retro(v_retro_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.close_polls_with_retro()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.phase = 'summary' AND OLD.phase IS DISTINCT FROM 'summary' OR NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  PERFORM public.finish_poll(p.id) FROM public.retro_polls p WHERE p.retro_id = NEW.id AND p.closed_at IS NULL;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- As in 076: a poll never keeps a retro from finishing. It takes no more answers either way.
  RAISE WARNING 'The poll of this retro could not be closed: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER close_polls_with_retro
  AFTER UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.close_polls_with_retro();

-- For the job below; like delete_expired_moods() (076).
CREATE OR REPLACE FUNCTION public.delete_expired_poll_answers()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH expired AS (
    SELECT a.poll_id, a.user_id FROM public.retro_poll_answers a WHERE a.expires_at <= now() FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.retro_poll_answers a USING expired e WHERE a.poll_id = e.poll_id AND a.user_id = e.user_id RETURNING 1
  )
  SELECT count(*) FROM gone
$$;

REVOKE ALL ON FUNCTION public.poll_options_are_valid(text[]), public.finish_poll(uuid), public.hold_moderated_retro(uuid),
  public.close_polls_with_retro(), public.delete_expired_poll_answers() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.polls_of_retro(uuid), public.start_poll(uuid, uuid, text, text[]), public.close_poll(uuid),
  public.answer_poll(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.polls_of_retro(uuid), public.start_poll(uuid, uuid, text, text[]), public.close_poll(uuid),
  public.answer_poll(uuid, integer) TO authenticated;

-- Scheduling a name again replaces its job.
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NULL THEN
    CREATE EXTENSION pg_cron;
  END IF;
  PERFORM cron.schedule('delete-expired-poll-answers', '0 * * * *', 'SELECT public.delete_expired_poll_answers()');
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
