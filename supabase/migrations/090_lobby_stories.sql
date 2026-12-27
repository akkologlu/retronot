-- Two things for the lobby: one word for the sprint, and what the team did last time.
--
-- 1. One word. While the retro is in its lobby, everybody who takes part can choose one of
--    twelve words, once. A second choice changes nothing: whoever asks again is told the
--    word that counts. Everybody sees how often each word was chosen. Nobody is given the
--    names, but in a small room one can guess who it was when a number grows. The pages
--    promise nothing else. It has nothing to do with the check-in of 076, which goes on
--    showing nothing before the lobby closes, and nothing at all below three answers.
-- 2. The numbers stand on the retro (retros.words), so they arrive with the change feed that
--    every page has. Only the database writes them, whatever a request says: they are
--    counted anew each time. The application publishes them once for several choices of
--    the same moment (publish_words). `rev` grows, so a page never shows older numbers.
-- 3. When the lobby closes, the last numbers are kept and who chose what is deleted. In a
--    lobby that is never started single choices go after 22 to 23 hours, as in 076.
-- 4. Last time. team_recap() gives at most three things about the previous retro of the team
--    (the one that a review of actions looks at, 062): the topic with the most votes, one
--    action that was done, one that is open. Only to people in the lobby who may open that
--    retro as well. If two topics share the first place both are named, if more, none.
--    Texts are cut to 120 characters. Nothing is written down anywhere.
--
-- playful_state() gets the parts 'words', 'recap' and 'build' (089), so none of this is a
-- request of its own. Without 089 it leaves 'build' out.
--
-- Changes no existing row. Works with the application before it. Needs 074, 080, 083 and
-- pg_cron as 076. Safe to repeat; after running 080, 083 or 086 again, run this again too.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/974_lobby_and_build_preflight.sql
-- Undo:   supabase/operations/rollback_090_lobby_stories.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL
     OR to_regprocedure('public.may_see_retro(uuid)') IS NULL
     OR to_regprocedure('public.playful_state(uuid, text[], uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 074, 080 and 083 have to be in place first';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. One word for the sprint
-- ---------------------------------------------------------------------------

-- The names of src/lib/engagement/catalog.ts. When a choice was made is not kept, as in 076.
CREATE TABLE IF NOT EXISTS public.retro_words (
  retro_id uuid NOT NULL REFERENCES public.retros(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  word text NOT NULL CONSTRAINT retro_words_known CHECK (word IN ('calm', 'chaotic', 'productive', 'blocked', 'fun', 'exhausting',
    'smooth', 'surprising', 'focused', 'confusing', 'rewarding', 'intense')),
  expires_at timestamptz NOT NULL DEFAULT date_trunc('hour', clock_timestamp(), 'UTC') + interval '23 hours',
  PRIMARY KEY (retro_id, user_id)
);
ALTER TABLE public.retro_words ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_words FROM PUBLIC, anon, authenticated;
CREATE SEQUENCE IF NOT EXISTS public.retro_words_rev;
REVOKE ALL ON SEQUENCE public.retro_words_rev FROM PUBLIC, anon, authenticated;

-- {"rev": 12, "counts": {"calm": 3}}. NULL until somebody has chosen.
ALTER TABLE public.retros ADD COLUMN IF NOT EXISTS words jsonb;

-- Of people who still take part.
CREATE OR REPLACE FUNCTION public.count_words(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_object_agg(x.word, x.n), '{}') FROM (
    SELECT s.word, count(*) AS n FROM public.retro_words s
    WHERE s.retro_id = p_retro_id AND s.expires_at > clock_timestamp() AND public.takes_part_in_retro(p_retro_id, s.user_id)
    GROUP BY s.word) x
$$;

-- Whoever writes the numbers, they are counted here. The row is locked by then, so no choice
-- is on its way (choose_word holds the row too).
CREATE OR REPLACE FUNCTION public.write_words()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- A request cannot bring numbers along; a restored backup keeps its own.
    IF auth.uid() IS NOT NULL THEN
      NEW.words := NULL;
    END IF;
  ELSIF OLD.phase = 'lobby' AND NEW.phase IS DISTINCT FROM 'lobby' THEN
    NEW.words := NULLIF(public.count_words(NEW.id), '{}');
    IF NEW.words IS NOT NULL THEN
      NEW.words := jsonb_build_object('rev', nextval('public.retro_words_rev'), 'counts', NEW.words);
    END IF;
    DELETE FROM public.retro_words s WHERE s.retro_id = NEW.id;
  ELSIF NEW.words IS DISTINCT FROM OLD.words THEN
    NEW.words := CASE WHEN OLD.phase = 'lobby'
      THEN jsonb_build_object('rev', nextval('public.retro_words_rev'), 'counts', public.count_words(NEW.id))
      ELSE OLD.words END;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- An extra must never keep a retro from starting.
  RAISE WARNING 'The words of this retro could not be counted: %', SQLERRM;
  NEW.words := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.words END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.count_words(uuid), public.write_words() FROM PUBLIC, anon, authenticated;

-- Its name puts it after the guards.
CREATE OR REPLACE TRIGGER write_words
  BEFORE INSERT OR UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.write_words();

-- What the caller may know besides the numbers: whether the lobby is open, and their own word.
CREATE OR REPLACE FUNCTION public.my_word(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object('open', r.phase = 'lobby' AND r.archived_at IS NULL,
    'mine', (SELECT s.word FROM public.retro_words s WHERE s.retro_id = r.id AND s.user_id = auth.uid() AND s.expires_at > now()))
  FROM public.retros r WHERE r.id = p_retro_id AND public.may_see_retro(r.id)
$$;

-- The first choice counts. Asked again, with the same word or another, it answers with the
-- word that counts and changes nothing.
CREATE OR REPLACE FUNCTION public.choose_word(p_retro_id uuid, p_word text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mine text;
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;
  -- As in 076: a choice waits for a phase change that is being saved, and the other way round.
  PERFORM 1 FROM public.retros r
  WHERE r.id = p_retro_id AND r.phase = 'lobby' AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The retro has started' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;

  -- One after the other, so that the numbers belong to their `rev`.
  PERFORM pg_advisory_xact_lock(hashtextextended('retro_words:' || p_retro_id, 0));
  INSERT INTO public.retro_words AS s (retro_id, user_id, word) VALUES (p_retro_id, auth.uid(), p_word)
  ON CONFLICT (retro_id, user_id) DO UPDATE SET word = EXCLUDED.word, expires_at = EXCLUDED.expires_at
    WHERE s.expires_at <= clock_timestamp();
  SELECT s.word INTO v_mine FROM public.retro_words s WHERE s.retro_id = p_retro_id AND s.user_id = auth.uid();
  RETURN jsonb_build_object('open', true, 'mine', v_mine,
    'words', jsonb_build_object('rev', nextval('public.retro_words_rev'), 'counts', public.count_words(p_retro_id)));
END;
$$;

-- Tells everybody the numbers as they are now, if they are not what the retro says already.
CREATE OR REPLACE FUNCTION public.publish_words(p_retro_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RETURN false;
  END IF;
  -- '{}' stands for "count": write_words() puts the numbers there.
  UPDATE public.retros r SET words = '{}'
  WHERE r.id = p_retro_id AND r.phase = 'lobby' AND r.archived_at IS NULL
    AND COALESCE(r.words -> 'counts', '{}') <> public.count_words(r.id);
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_expired_words()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH expired AS (
    SELECT s.retro_id, s.user_id FROM public.retro_words s WHERE s.expires_at <= now() FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.retro_words s USING expired e WHERE s.retro_id = e.retro_id AND s.user_id = e.user_id RETURNING 1
  )
  SELECT count(*) FROM gone
$$;

REVOKE ALL ON FUNCTION public.my_word(uuid), public.choose_word(uuid, text), public.publish_words(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_word(uuid), public.choose_word(uuid, text), public.publish_words(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.delete_expired_words() FROM PUBLIC, anon, authenticated;

-- Scheduling a name again replaces its job.
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NULL THEN
    CREATE EXTENSION pg_cron;
  END IF;
  PERFORM cron.schedule('delete-expired-words', '0 * * * *', 'SELECT public.delete_expired_words()');
END $$;

-- ---------------------------------------------------------------------------
-- 2. Last time
-- ---------------------------------------------------------------------------

-- One line of at most 120 characters.
CREATE OR REPLACE FUNCTION public.recap_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN length(x) > 120 THEN rtrim(left(x, 119)) || '…' ELSE x END
  FROM (SELECT btrim(regexp_replace(p_text, '\s+', ' ', 'g')) AS x) t
$$;

CREATE OR REPLACE FUNCTION public.team_recap(p_retro_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH last AS (
    SELECT p.id FROM public.retros r JOIN public.retros p ON p.team_id = r.team_id
    WHERE r.id = p_retro_id AND r.phase = 'lobby' AND r.archived_at IS NULL AND public.takes_part_in_retro(r.id, auth.uid())
      AND p.id <> r.id AND p.phase = 'summary' AND p.archived_at IS NULL
    ORDER BY p.created_at DESC, p.id DESC LIMIT 1
  ), seen AS (
    -- Asked on its own: being in this lobby does not open the other retro.
    SELECT l.id FROM last l WHERE public.may_see_retro(l.id)
  ), topic AS (
    SELECT COALESCE(g.id, c.id) AS id, COALESCE(g.created_at, c.created_at) AS created_at,
      -- A group that nobody named is called by its oldest card.
      COALESCE(NULLIF(NULLIF(btrim(g.name), ''), 'Group'), (array_agg(c.content ORDER BY c.created_at, c.id))[1]) AS title,
      sum((SELECT count(*) FROM public.retro_votes v WHERE v.card_id = c.id)) AS votes
    FROM public.retro_cards c JOIN seen s ON s.id = c.retro_id LEFT JOIN public.retro_groups g ON g.id = c.group_id
    GROUP BY COALESCE(g.id, c.id), COALESCE(g.created_at, c.created_at), g.name
  ), winners AS (
    SELECT t.* FROM topic t WHERE t.votes > 0 AND t.votes = (SELECT max(x.votes) FROM topic x)
  ), action AS (
    SELECT a.content, a.created_at, a.id, a.carried_over_from IS NOT NULL AS carried,
      a.completed IS TRUE OR a.resolution = 'done' AS done, a.resolution IS NULL AND a.completed IS NOT TRUE AS open
    FROM public.action_items a JOIN seen s ON s.id = a.retro_id
  ), brief AS (
    SELECT (SELECT CASE WHEN count(*) <= 2 THEN jsonb_agg(t.title ORDER BY t.created_at, t.id) END FROM winners t) AS topics,
      (SELECT a.content FROM action a WHERE a.done ORDER BY a.created_at, a.id LIMIT 1) AS done,
      (SELECT jsonb_build_object('text', a.content, 'carried', a.carried) FROM action a WHERE a.open ORDER BY a.created_at, a.id LIMIT 1) AS open
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'topics', (SELECT jsonb_agg(public.recap_text(t.x) ORDER BY t.i) FROM jsonb_array_elements_text(b.topics) WITH ORDINALITY AS t (x, i)),
    'done', public.recap_text(b.done),
    'open', CASE WHEN b.open IS NOT NULL THEN jsonb_build_object('text', public.recap_text(b.open ->> 'text'), 'carried', b.open -> 'carried') END))
  FROM brief b WHERE (b.topics, b.done, b.open) IS DISTINCT FROM (NULL::jsonb, NULL::text, NULL::jsonb)
$$;

REVOKE ALL ON FUNCTION public.team_recap(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.team_recap(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.recap_text(text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. In the request that a page makes anyway
-- ---------------------------------------------------------------------------

-- As in 080 and 086, with the parts of 089 and 090.
CREATE OR REPLACE FUNCTION public.playful_offers()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(x.part ORDER BY x.part) FILTER (WHERE to_regprocedure(x.needs) IS NOT NULL), '{}')
  FROM (VALUES ('mood', 'public.retro_mood(uuid)'), ('themes', 'public.board_cards_themed(uuid)'),
    ('reactions', 'public.card_reactions(uuid, uuid[])'), ('polls', 'public.polls_of_retro(uuid)'),
    ('looks', 'public.save_card(uuid, text, text, text, text, text)'), ('same_here', 'public.set_same_here(uuid, boolean)'),
    ('own_name', 'public.reveal_myself(uuid, timestamptz)'), ('blind_votes', 'public.my_counted_retro_ids()'),
    ('volunteer', 'public.volunteer_for_action(uuid)'), ('build', 'public.build_stage(uuid)'),
    ('words', 'public.choose_word(uuid, text)'), ('recap', 'public.team_recap(uuid)')) AS x (part, needs)
$$;

-- As in 083, with three more parts.
CREATE OR REPLACE FUNCTION public.playful_state(p_retro_id uuid, p_parts text[] DEFAULT NULL, p_card_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_offers text[] := public.playful_offers();
  v_answer jsonb := '{}';
  v_reactions jsonb;
BEGIN
  IF NOT public.may_see_retro(p_retro_id) THEN
    RETURN NULL;
  END IF;

  IF 'mood' = ANY (v_offers) AND (p_parts IS NULL OR 'mood' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('mood', public.retro_mood(p_retro_id));
  END IF;
  IF 'polls' = ANY (v_offers) AND (p_parts IS NULL OR 'polls' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('polls', public.polls_of_retro(p_retro_id));
  END IF;
  IF 'reactions' = ANY (v_offers) AND (p_parts IS NULL OR 'reactions' = ANY (p_parts)) THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') INTO v_reactions FROM public.card_reactions(p_retro_id, p_card_ids) c;
    IF v_reactions = '[]' AND EXISTS (SELECT 1 FROM public.retros r WHERE r.id = p_retro_id AND r.phase IN ('lobby', 'review', 'write'))
       AND EXISTS (SELECT 1 FROM public.retro_card_reactions c WHERE c.retro_id = p_retro_id) THEN
      v_reactions := 'null';
    END IF;
    v_answer := v_answer || jsonb_build_object('reactions', v_reactions);
  END IF;
  IF 'words' = ANY (v_offers) AND (p_parts IS NULL OR 'words' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('words', public.my_word(p_retro_id));
  END IF;
  IF 'recap' = ANY (v_offers) AND (p_parts IS NULL OR 'recap' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('recap', public.team_recap(p_retro_id));
  END IF;
  IF 'build' = ANY (v_offers) AND (p_parts IS NULL OR 'build' = ANY (p_parts)) THEN
    v_answer := v_answer || jsonb_build_object('build', public.build_stage(p_retro_id));
  END IF;
  RETURN v_answer || jsonb_build_object('offers', to_jsonb(v_offers));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
