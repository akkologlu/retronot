-- Undoes 089: the rockets go, with how far they were. Retros, people and cards stay. The
-- application no longer shows one once this database does not name it. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS keep_build ON public.retro_cards;
DROP TRIGGER IF EXISTS start_build ON public.retros;
DROP FUNCTION IF EXISTS public.build_step(public.retros);
DROP FUNCTION IF EXISTS public.build_stage(uuid);
DROP FUNCTION IF EXISTS public.keep_build();
DROP FUNCTION IF EXISTS public.start_build();
DROP FUNCTION IF EXISTS public.build_reached(uuid, integer);
DROP TABLE IF EXISTS public.retro_builds;

NOTIFY pgrst, 'reload schema';
COMMIT;
