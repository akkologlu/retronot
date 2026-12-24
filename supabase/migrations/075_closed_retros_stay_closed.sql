-- What a retro decided stays as it was decided.
--
-- The pages offer each change only in its phase. The database did not ask: through
-- the API every member could rewrite the text, the author and the assignee of any
-- action, and groups, cards and actions of finished and archived retros could still
-- be changed. Votes disappeared together with a card that was deleted afterwards.
--
-- 1. Action items. The moderator adds and deletes them while the retro reviews or
--    discusses, in their own name, for people of the team, with a card of the same
--    retro, and sets the due date until the retro is finished. Every member can
--    complete one, also afterwards. Nothing else about an action ever changes.
-- 2. Cards and groups. People group while the retro groups. Authors change and
--    delete their cards until voting starts, and reveal themselves until the retro
--    is finished.
-- 3. A finished retro changes in no other way than being archived. An archived one
--    is read only until its creator brings it back.
-- 4. Templates: who made one changes and deletes it, as long as they are in the team.
--
-- A request can still be on its way when the moderator goes on. Actions are therefore
-- taken during the first 15 seconds of the next phase too, as cards are since 071.
--
-- Changes no data. Works with the application before and after it. Needs 074. Safe
-- to repeat; do not run 074 again afterwards.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/986_closed_retros_preflight.sql
-- Undo:   supabase/operations/rollback_075_closed_retros.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_others text;
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.resolve_previous_action_item(uuid, uuid, text)') IS NULL
     OR (SELECT count(*) FROM pg_trigger t
         JOIN (VALUES ('public.retros', 'guard_retro_changes', 'public.guard_retro_changes()'),
                      ('public.retro_cards', 'protect_card_owner', 'public.protect_card_owner()'),
                      ('public.action_items', 'guard_action_item_resolution', 'public.guard_action_item_resolution()')) AS n(tbl, trg, fn)
           ON t.tgrelid = to_regclass(n.tbl) AND t.tgname = n.trg AND t.tgfoid = to_regprocedure(n.fn)
         WHERE t.tgenabled IN ('O', 'A')) <> 3 THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 062, 068, 069 and 074 have to be in place first';
  END IF;
  -- Rules add up: one that is not known here could let people change templates again.
  SELECT string_agg(p.polname, ', ' ORDER BY p.polname) INTO v_others
  FROM pg_policy p
  WHERE p.polrelid = 'public.retro_templates'::regclass
    AND p.polname NOT IN ('Team members can view templates', 'Team members can create templates',
                          'Template creator can update', 'Template creator can delete');
  IF v_others IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was changed: there are rules for templates this migration does not know: %', v_others;
  END IF;
END $$;

-- Like the guards of 058, 062, 068 and 069 the four below must stay SECURITY INVOKER:
-- current_user is a client role only for a change that comes straight from the API,
-- not for a review decision, for dissolving a group or for a foreign key.
-- They compare whole rows, so a new column is protected without a change here. Their
-- names put them after the older guards: the messages of those stay as they are.
-- HINT 'phase' tells the application that the retro has moved on.

-- ---------------------------------------------------------------------------
-- 1. Action items
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_action_items()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_team_id uuid;
  v_phase text;
  v_archived boolean;
  v_moderates boolean;
  v_on_its_way boolean;
  v_allowed public.action_items;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN v_retro_id := NEW.retro_id; ELSE v_retro_id := OLD.retro_id; END IF;
  -- phase_started_at comes from the clock of the application: hence the 5 seconds.
  SELECT r.team_id, r.phase, r.archived_at IS NOT NULL,
    COALESCE(COALESCE(r.moderator_id, r.created_by) = auth.uid(), false),
    COALESCE(r.phase_started_at BETWEEN now() - interval '15 seconds' AND now() + interval '5 seconds', false)
  INTO v_team_id, v_phase, v_archived, v_moderates, v_on_its_way
  FROM public.retros r WHERE r.id = v_retro_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found' USING ERRCODE = '42501';
  END IF;
  IF v_archived THEN
    RAISE EXCEPTION 'This retro is archived' USING ERRCODE = '42501', HINT = 'phase';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_allowed := OLD;
    v_allowed.completed := COALESCE(NEW.completed, OLD.completed);
    IF v_moderates THEN
      v_allowed.due_date := NEW.due_date;
    END IF;
    IF NEW IS DISTINCT FROM v_allowed THEN
      RAISE EXCEPTION 'An action item can only be completed; its moderator can change the due date' USING ERRCODE = '42501';
    END IF;
    IF NEW.due_date IS DISTINCT FROM OLD.due_date AND v_phase IS NOT DISTINCT FROM 'summary' AND NOT v_on_its_way THEN
      RAISE EXCEPTION 'This retro is finished' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT v_moderates THEN
    RAISE EXCEPTION 'Only the moderator adds and deletes action items' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- While reviewing: the ones that were carried over.
    IF (v_phase IN ('review', 'discuss') OR v_on_its_way) IS NOT TRUE THEN
      RAISE EXCEPTION 'Action items can no longer be deleted: the retro has moved on' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
    RETURN OLD;
  END IF;

  IF (v_phase = 'discuss' OR v_on_its_way) IS NOT TRUE THEN
    RAISE EXCEPTION 'Action items are added while discussing' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  NEW.created_by := COALESCE(NEW.created_by, auth.uid());
  -- Decides the order in a review.
  NEW.created_at := now();
  IF NEW.created_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'An action item can only be added in your own name' USING ERRCODE = '42501';
  END IF;
  -- owner_id is from before assigned_to_user_id. Nothing uses it.
  IF NEW.owner_id IS NOT NULL
     OR NEW.assigned_to_user_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = v_team_id AND m.user_id = NEW.assigned_to_user_id)
        -- A retro without a team has nothing but the entries.
        AND NOT (v_team_id IS NULL AND EXISTS (SELECT 1 FROM public.retro_participants p
                                               WHERE p.retro_id = v_retro_id AND p.user_id = NEW.assigned_to_user_id)) THEN
    RAISE EXCEPTION 'An action item can only be assigned to a member of the team' USING ERRCODE = '42501';
  END IF;
  IF NEW.card_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.retro_cards c WHERE c.id = NEW.card_id AND c.retro_id = v_retro_id) THEN
    RAISE EXCEPTION 'This card is not part of the retro' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER guard_action_items
  BEFORE INSERT OR UPDATE OR DELETE ON public.action_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_action_items();

-- ---------------------------------------------------------------------------
-- 2. Cards and groups
-- ---------------------------------------------------------------------------

-- Who may change what about a card is decided by protect_card_owner (069) and the
-- rules, and when one can be added by 071. This only adds until when it changes.
CREATE OR REPLACE FUNCTION public.protect_cards_by_phase()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_phase text;
  v_archived boolean;
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (TG_OP <> 'UPDATE' OR NEW IS DISTINCT FROM OLD) THEN
    SELECT r.phase, r.archived_at IS NOT NULL INTO v_phase, v_archived
    FROM public.retros r WHERE r.id = CASE TG_OP WHEN 'INSERT' THEN NEW.retro_id ELSE OLD.retro_id END;
    IF v_archived THEN
      RAISE EXCEPTION 'This retro is archived' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
    -- The votes for a card go with it, and people voted for the text they read.
    IF (TG_OP = 'DELETE' OR TG_OP = 'UPDATE' AND NEW.content IS DISTINCT FROM OLD.content)
       AND (v_phase IN ('review', 'write', 'group')) IS NOT TRUE THEN
      RAISE EXCEPTION 'This card can no longer be changed: the retro has moved on' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF (NEW.group_id, NEW.column_name) IS DISTINCT FROM (OLD.group_id, OLD.column_name) AND v_phase IS DISTINCT FROM 'group' THEN
        RAISE EXCEPTION 'Cards can only be moved while grouping' USING ERRCODE = '42501', HINT = 'phase';
      END IF;
      IF COALESCE(v_phase, 'summary') = 'summary' THEN
        RAISE EXCEPTION 'This retro is finished' USING ERRCODE = '42501', HINT = 'phase';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER protect_cards_by_phase
  BEFORE INSERT OR UPDATE OR DELETE ON public.retro_cards
  FOR EACH ROW EXECUTE FUNCTION public.protect_cards_by_phase();

CREATE OR REPLACE FUNCTION public.guard_groups()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_allowed public.retro_groups;
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF NOT EXISTS (SELECT 1 FROM public.retros r
                   WHERE r.id = CASE TG_OP WHEN 'INSERT' THEN NEW.retro_id ELSE OLD.retro_id END
                     AND r.phase = 'group' AND r.archived_at IS NULL) THEN
      RAISE EXCEPTION 'Groups can only be changed while grouping' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      v_allowed := OLD;
      v_allowed.name := NEW.name;
      IF NEW IS DISTINCT FROM v_allowed THEN
        RAISE EXCEPTION 'Only the name of a group can be changed' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER guard_groups
  BEFORE INSERT OR UPDATE OR DELETE ON public.retro_groups
  FOR EACH ROW EXECUTE FUNCTION public.guard_groups();

-- As in 074, except for the phase.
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

  -- A group of one card means nothing any more, so tidying it up may come late, but
  -- a finished or archived retro stays as it is. The page does not ask for an answer.
  IF NOT EXISTS (SELECT 1 FROM public.retros r WHERE r.id = v_retro_id
                 AND r.phase IN ('group', 'vote', 'discuss') AND r.archived_at IS NULL) THEN
    RETURN;
  END IF;

  -- Atomic: check count and delete in one transaction
  IF (SELECT COUNT(*) FROM public.retro_cards WHERE group_id = p_group_id) <= 1 THEN
    UPDATE public.retro_cards SET group_id = NULL WHERE group_id = p_group_id;
    DELETE FROM public.retro_groups WHERE id = p_group_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Finished and archived retros
-- ---------------------------------------------------------------------------

-- Everything about an archived retro is closed by guard_retro_changes (068). Without
-- this, a moderator could also start the 15 seconds above again and again.
CREATE OR REPLACE FUNCTION public.guard_retros_when_finished()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_allowed public.retros;
BEGIN
  IF current_user IN ('anon', 'authenticated') AND OLD.phase = 'summary' THEN
    v_allowed := OLD;
    v_allowed.archived_at := NEW.archived_at;
    IF NEW IS DISTINCT FROM v_allowed THEN
      RAISE EXCEPTION 'This retro is finished' USING ERRCODE = '42501', HINT = 'phase';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER guard_retros_when_finished
  BEFORE UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.guard_retros_when_finished();

-- As in 059, except that an archived retro decides nothing.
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
  IF v_retro.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This retro is archived' USING ERRCODE = '42501';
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

-- ---------------------------------------------------------------------------
-- 4. Templates
-- ---------------------------------------------------------------------------

-- The rule for changing one is also the rule for what it becomes: it cannot be
-- given to somebody else, nor to a team one is not in.
ALTER POLICY "Template creator can update" ON public.retro_templates
  USING (created_by = auth.uid() AND public.is_team_member(team_id));
ALTER POLICY "Template creator can delete" ON public.retro_templates
  USING (created_by = auth.uid() AND public.is_team_member(team_id));

COMMIT;
