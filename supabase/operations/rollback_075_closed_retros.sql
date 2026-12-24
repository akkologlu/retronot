-- Undoes 075. Changes no data. Safe to repeat.
--
-- Use it only if 075 refuses something the application has to do. It works with the
-- application from before 075 and with the one after it.
--
-- Back to how it was before 075: through the API every member can rewrite actions,
-- and groups, cards and actions of finished and archived retros can be changed. What
-- is changed or deleted that way cannot be brought back.
--
-- Stays, on purpose: people who left a team no longer change its templates. The
-- application never needs that.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: 074 is not in place';
  END IF;
END $$;

DROP TRIGGER IF EXISTS guard_action_items ON public.action_items;
DROP TRIGGER IF EXISTS protect_cards_by_phase ON public.retro_cards;
DROP TRIGGER IF EXISTS guard_groups ON public.retro_groups;
DROP TRIGGER IF EXISTS guard_retros_when_finished ON public.retros;
DROP FUNCTION IF EXISTS public.guard_action_items();
DROP FUNCTION IF EXISTS public.protect_cards_by_phase();
DROP FUNCTION IF EXISTS public.guard_groups();
DROP FUNCTION IF EXISTS public.guard_retros_when_finished();

-- As in 074.
CREATE OR REPLACE FUNCTION public.dissolve_group_if_empty(p_group_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_retro_id uuid;
BEGIN
  SELECT retro_id INTO v_retro_id FROM public.retro_groups WHERE id = p_group_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Not a participant of this retro';
  END IF;

  -- Atomic: check count and delete in one transaction
  IF (SELECT COUNT(*) FROM public.retro_cards WHERE group_id = p_group_id) <= 1 THEN
    UPDATE public.retro_cards SET group_id = NULL WHERE group_id = p_group_id;
    DELETE FROM public.retro_groups WHERE id = p_group_id;
  END IF;
END;
$$;

-- As in 059.
CREATE OR REPLACE FUNCTION public.resolve_previous_action_item(
  p_retro_id uuid,
  p_item_id uuid,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_retro public.retros%ROWTYPE;
  v_action public.action_items%ROWTYPE;
  v_found boolean;
  v_review jsonb;
  v_recorded text;
  v_status text;
  v_applied boolean := false;
  v_config jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('done', 'carried', 'dropped') THEN
    RAISE EXCEPTION 'Invalid decision' USING ERRCODE = '22023';
  END IF;

  -- Someone outside the team neither locks the row nor learns that it exists.
  SELECT r.* INTO v_retro
  FROM public.retros r
  WHERE r.id = p_retro_id
    AND (EXISTS (SELECT 1 FROM public.team_members tm
                 WHERE tm.team_id = r.team_id AND tm.user_id = v_user)
      OR EXISTS (SELECT 1 FROM public.teams t
                 WHERE t.id = r.team_id AND t.owner_id = v_user))
  FOR UPDATE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;
  IF COALESCE(v_retro.moderator_id, v_retro.created_by) IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF v_retro.phase IS DISTINCT FROM 'review' THEN
    RAISE EXCEPTION 'Wrong phase';
  END IF;

  v_review := v_retro.config -> 'previousActionReview';
  IF v_review IS NOT NULL AND NOT public.action_review_is_valid(v_review) THEN
    RAISE EXCEPTION 'This review is damaged. An administrator has to repair it by hand.';
  END IF;
  SELECT i.item ->> 'status' INTO v_recorded
  FROM jsonb_array_elements(v_review -> 'items') AS i(item)
  WHERE i.item ->> 'id' = p_item_id::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Action item not found';
  END IF;

  SELECT a.* INTO v_action
  FROM public.action_items a
  JOIN public.retros source ON source.id = a.retro_id
  WHERE a.id = p_item_id
    AND source.id <> v_retro.id
    AND source.team_id = v_retro.team_id
    AND source.phase = 'summary'
  FOR UPDATE OF a;
  v_found := FOUND;

  IF v_found AND v_action.resolution IS NOT NULL THEN
    v_status := v_action.resolution;

  ELSIF v_found THEN
    -- A new statement, so it sees everything committed before the lock was granted.
    v_status := public.action_review_evidence(p_item_id);
    IF v_status = 'ambiguous' THEN
      RAISE EXCEPTION 'Earlier records of this action item disagree. An administrator has to decide it by hand.';
    END IF;
    IF v_status = 'open' THEN
      v_status := p_decision;
      v_applied := true;
    END IF;

    UPDATE public.action_items
    SET completed = (v_status = 'done'), resolution = v_status, resolved_at = now()
    WHERE id = p_item_id;

    IF v_applied AND v_status = 'carried' THEN
      INSERT INTO public.action_items
        (retro_id, content, assigned_to_user_id, due_date, created_by, carried_over_from)
      VALUES
        (v_retro.id, v_action.content, v_action.assigned_to_user_id,
         v_action.due_date, v_user, p_item_id);
    END IF;

  ELSIF v_recorded <> 'pending' THEN
    v_status := v_recorded; -- decided, and the action is gone: nothing left to change

  ELSE
    -- Deleted, or never an action this retro could review. Dropping it only
    -- updates the review, so that the retro can go on.
    IF p_decision <> 'dropped' THEN
      RAISE EXCEPTION 'This action item no longer exists. Drop it to continue.';
    END IF;
    v_status := 'dropped';
    v_applied := true;
  END IF;

  -- Only this item's status changes; every other key and item is kept.
  v_config := v_retro.config;
  IF v_recorded <> v_status THEN
    v_config := jsonb_set(v_config, '{previousActionReview,items}', (
      SELECT jsonb_agg(
        CASE WHEN i.item ->> 'id' = p_item_id::text
             THEN i.item || jsonb_build_object('status', v_status)
             ELSE i.item END
        ORDER BY i.position)
      FROM jsonb_array_elements(v_review -> 'items') WITH ORDINALITY AS i(item, position)));
    UPDATE public.retros SET config = v_config WHERE id = v_retro.id;
  END IF;

  RETURN jsonb_build_object(
    'status', v_status,
    'applied', v_applied,
    'conflict', v_status <> p_decision,
    'config', v_config);
END;
$$;

COMMIT;
