-- Undoes 068: its two guards and its function go, and claim_moderator and
-- transfer_moderator are again those of 058, word for word. Changes no data.
-- Safe to repeat.
--
-- Everything 068 closed is open again afterwards, so use it only if 068 refuses
-- something the application has to do. The application needs no change for it.
-- Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS guard_retro_changes ON public.retros;
DROP TRIGGER IF EXISTS a_guard_votes ON public.retro_votes;
DROP FUNCTION IF EXISTS public.guard_retro_changes();
DROP FUNCTION IF EXISTS public.guard_votes();
DROP FUNCTION IF EXISTS public.voting_is_open(uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.claim_moderator(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moderator uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.retro_participants
    WHERE retro_id = p_retro_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Not a participant';
  END IF;

  SELECT COALESCE(moderator_id, created_by) INTO v_moderator
  FROM public.retros
  WHERE id = p_retro_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  IF v_moderator = auth.uid() THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.retro_presence
    WHERE retro_id = p_retro_id
      AND user_id = v_moderator
      AND last_seen_at > now() - interval '90 seconds'
  ) THEN
    RAISE EXCEPTION 'A moderator is already active';
  END IF;

  UPDATE public.retros SET moderator_id = auth.uid() WHERE id = p_retro_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.transfer_moderator(p_retro_id uuid, p_new_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moderator uuid;
BEGIN
  SELECT COALESCE(moderator_id, created_by) INTO v_moderator
  FROM public.retros
  WHERE id = p_retro_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  IF v_moderator IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.retro_participants
    WHERE retro_id = p_retro_id AND user_id = p_new_user_id
  ) THEN
    RAISE EXCEPTION 'User is not a retro participant';
  END IF;

  UPDATE public.retros SET moderator_id = p_new_user_id WHERE id = p_retro_id;
END;
$$;

COMMIT;
