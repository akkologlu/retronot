-- How far a team has built its rocket while it writes: one of five steps, never who.
--
-- 1. The step depends on how many different people have a card, measured against how many
--    were in the retro when writing began. The number of cards does not matter: of
--    fifteen people, four with a card each are further than one with four.
-- 2. Pages learn the step (0 to 4) and nothing else: neither how many people have written
--    nor how many are missing. The first step waits for three people, as the results of the
--    check-in do (076): with fewer it would say that the other cards are all by one person.
--    With fewer than five people at the beginning there is no rocket at all.
-- 3. The step stays when a card is deleted, somebody leaves or others join later.
--
-- Pages learn the step in playful_state() (090 adds it there), a request they make on joining
-- and about once a minute, and then with the row of the retro, which they read every 10
-- seconds anyway: build_step() is a column of that row that is worked out for whoever asks.
-- So this is no request, no message and no change of the retro. There is a step only while
-- the retro writes, and only for people who take part: others in the team may read the row,
-- and find nothing there. That is why the step is not saved in it.
--
-- A retro that is writing when this is applied has no rocket. Changes no existing row, rule
-- or function. Works with the application before it. Needs 074. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/974_lobby_and_build_preflight.sql
-- Undo:   supabase/operations/rollback_089_build_together.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migration 074 has to be in place first';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.retro_builds (
  retro_id uuid PRIMARY KEY REFERENCES public.retros(id) ON DELETE CASCADE,
  -- Who was there when writing began for the first time.
  cohort integer NOT NULL,
  -- The furthest step so far.
  stage smallint NOT NULL DEFAULT 0 CONSTRAINT retro_builds_stage_known CHECK (stage BETWEEN 0 AND 4)
);
ALTER TABLE public.retro_builds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_builds FROM PUBLIC, anon, authenticated;

-- 20, 40, 60 and 80 percent, from three people on. The last fifth is not waited for.
CREATE OR REPLACE FUNCTION public.build_reached(p_retro_id uuid, p_cohort integer)
RETURNS smallint
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN x.people < 3 THEN 0 ELSE LEAST(4, x.people * 5 / GREATEST(p_cohort, 1)) END::smallint
  FROM (SELECT count(DISTINCT c.author_id) AS people FROM public.retro_cards c WHERE c.retro_id = p_retro_id) x
$$;

CREATE OR REPLACE FUNCTION public.start_build()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.phase = 'write' AND OLD.phase IS DISTINCT FROM 'write' THEN
    INSERT INTO public.retro_builds (retro_id, cohort)
    SELECT NEW.id, count(*) FROM public.retro_participants p
    WHERE p.retro_id = NEW.id AND public.takes_part_in_retro(NEW.id, p.user_id)
    ON CONFLICT (retro_id) DO NOTHING;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- An extra must never keep a retro from going on.
  RAISE WARNING 'The rocket of this retro could not be started: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.keep_build()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.retro_builds b SET stage = public.build_reached(b.retro_id, b.cohort)
  WHERE b.retro_id = NEW.retro_id AND b.stage < public.build_reached(b.retro_id, b.cohort);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'The rocket of this retro could not be continued: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER start_build
  AFTER UPDATE OF phase ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.start_build();
CREATE OR REPLACE TRIGGER keep_build
  AFTER INSERT ON public.retro_cards
  FOR EACH ROW EXECUTE FUNCTION public.keep_build();

-- Two people at the same moment may each not see the other's card yet, so what is reached
-- now is counted as well.
CREATE OR REPLACE FUNCTION public.build_stage(p_retro_id uuid)
RETURNS smallint
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT GREATEST(b.stage, public.build_reached(b.retro_id, b.cohort))
  FROM public.retro_builds b JOIN public.retros r ON r.id = b.retro_id
  WHERE b.retro_id = p_retro_id AND b.cohort >= 5 AND r.phase = 'write' AND public.takes_part_in_retro(r.id, auth.uid())
$$;

-- The same as a column of the retro: GET /retros?select=*,build_step
CREATE OR REPLACE FUNCTION public.build_step(public.retros)
RETURNS smallint
LANGUAGE sql
STABLE
SET search_path = ''
AS $$ SELECT public.build_stage($1.id) $$;

REVOKE ALL ON FUNCTION public.build_reached(uuid, integer), public.start_build(), public.keep_build() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.build_stage(uuid), public.build_step(public.retros) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.build_stage(uuid), public.build_step(public.retros) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
