-- "I'll take this": whoever takes part can take an open action that nobody has.
--
-- Until now an action got its person when it was added, and never again (075).
-- volunteer_for_action() is the one exception: it gives an action that has nobody to the
-- caller, while the retro discusses and after it is finished. Of two people at the same
-- moment one gets it; the other is told who has it. It never takes an action away from
-- somebody, never opens a completed one again, leaves alone what a later review has
-- decided (062), and changes nothing but the person. Asking again for one's own changes
-- nothing. The room sees it through the change feed that it has for actions.
--
-- Changes no data and no existing rule. Works with the application before it. Needs 074
-- and 075. Safe to repeat.
-- Before: supabase/checks/975_card_moments_preflight.sql
-- Undo:   supabase/operations/rollback_088_volunteers.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL
     OR to_regprocedure('public.guard_action_items()') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 074 and 075 have to be in place first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.volunteer_for_action(p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_item public.action_items%ROWTYPE;
BEGIN
  SELECT a.retro_id INTO v_retro_id FROM public.action_items a WHERE a.id = p_item_id;
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Action item not found' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase IN ('discuss', 'summary') AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Actions of this retro cannot be taken right now' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Action item not found' USING ERRCODE = '42501';
  END IF;

  -- The second of two waits here for the first and then finds that it has somebody.
  UPDATE public.action_items a SET assigned_to_user_id = auth.uid()
  WHERE a.id = p_item_id AND a.assigned_to_user_id IS NULL AND a.completed IS NOT TRUE AND a.resolution IS NULL;

  SELECT a.* INTO v_item FROM public.action_items a WHERE a.id = p_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Action item not found' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'status', CASE WHEN v_item.assigned_to_user_id = auth.uid() THEN 'yours'
                   WHEN v_item.assigned_to_user_id IS NOT NULL THEN 'taken' ELSE 'closed' END,
    'name', (SELECT u.full_name FROM public.users u WHERE u.id = v_item.assigned_to_user_id),
    'item', to_jsonb(v_item));
END;
$$;
REVOKE ALL ON FUNCTION public.volunteer_for_action(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.volunteer_for_action(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
