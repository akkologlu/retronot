-- Undoes 090. DELETES the words that were chosen and their numbers; retros and everything
-- else in them stay. To keep the numbers, first save this:
--   SELECT id, words FROM public.retros WHERE words IS NOT NULL;
--
-- The application hides both parts once this database does not name them. The hourly job
-- goes too; pg_cron stays, other jobs use it. Safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-expired-words';
  END IF;
END $$;
DROP TRIGGER IF EXISTS write_words ON public.retros;
DROP FUNCTION IF EXISTS public.write_words();
DROP FUNCTION IF EXISTS public.publish_words(uuid);
DROP FUNCTION IF EXISTS public.choose_word(uuid, text);
DROP FUNCTION IF EXISTS public.my_word(uuid);
DROP FUNCTION IF EXISTS public.count_words(uuid);
DROP FUNCTION IF EXISTS public.delete_expired_words();
DROP FUNCTION IF EXISTS public.team_recap(uuid);
DROP FUNCTION IF EXISTS public.recap_text(text);
DROP TABLE IF EXISTS public.retro_words;
DROP SEQUENCE IF EXISTS public.retro_words_rev;
ALTER TABLE public.retros DROP COLUMN IF EXISTS words;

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
  RETURN v_answer || jsonb_build_object('offers', to_jsonb(v_offers));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
