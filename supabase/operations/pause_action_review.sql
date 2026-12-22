-- Pauses action item reviews. Run it in the SQL editor before the application and
-- the schema are allowed to differ: before migrations 059-062, and before going
-- back to an application from before them. Works on both schemas; can be
-- repeated. See docs/database-readiness.md, section 10.
--
-- Before 059 it refuses while any retro is in its review phase. It never changes
-- a review or an action.
--
-- While paused, for every version of the application:
--   * a retro with action items to review waits in the lobby, with an error that
--     says so; a retro without any starts as usual;
--   * no review can be started, reopened, decided or edited, and no action can be
--     carried over; retros in their review phase wait;
--   * an action that a running review lists cannot be completed on the team page
--     either: the old application's "done" begins with exactly that request.
-- Everything else works.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Waits for requests that are being saved. In this order: a decision locks a
-- row of action_items before it writes to retros.
LOCK TABLE public.action_items IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.retros IN SHARE ROW EXCLUSIVE MODE;

-- Before 059, a decision is two requests, and one that is only half saved cannot be
-- told from damaged history. So the first rollout starts only when no retro is in
-- its review phase, whatever its review looks like. A review that is being started
-- was waited for above. From 059 on a decision is one transaction, and running
-- reviews simply wait.
DO $$
DECLARE
  v_active uuid[];
BEGIN
  IF to_regprocedure('public.resolve_previous_action_item(uuid, uuid, text)') IS NULL THEN
    SELECT array_agg(r.id ORDER BY r.id) INTO v_active FROM public.retros r WHERE r.phase = 'review';
    IF v_active IS NOT NULL THEN
      RAISE EXCEPTION 'Not paused, nothing was changed: % retro(s) are in their review phase. Complete these reviews first: %',
        cardinality(v_active), array_to_string(v_active[1:20], ', ');
    END IF;
  END IF;
END $$;

DROP TRIGGER IF EXISTS action_review_paused ON public.action_items;
DROP TRIGGER IF EXISTS action_review_paused ON public.retros;

-- SECURITY INVOKER: current_user is a client role only for requests of the API.
CREATE OR REPLACE FUNCTION public.action_item_review_paused()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF NEW.carried_over_from IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.carried_over_from IS DISTINCT FROM OLD.carried_over_from) THEN
    RAISE EXCEPTION 'Action item reviews are paused' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.completed AND OLD.completed IS NOT TRUE AND EXISTS (
       SELECT 1 FROM public.retros r
       WHERE r.phase = 'review'
         AND r.config @> jsonb_build_object('previousActionReview', jsonb_build_object('items',
               jsonb_build_array(jsonb_build_object('id', OLD.id, 'status', 'pending'))))) THEN
    RAISE EXCEPTION 'This action item is being reviewed, and reviews are paused. Please try again later.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- Applies to every role, so also to resolve_previous_action_item(). SECURITY
-- DEFINER, because what has to be reviewed must not depend on what the caller
-- may read. A trigger function cannot be called through the API.
CREATE OR REPLACE FUNCTION public.action_review_paused()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_to_review boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.phase = 'review' OR COALESCE(NEW.config ? 'previousActionReview', false) THEN
      RAISE EXCEPTION 'Action item reviews are paused' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.phase = 'lobby' AND NEW.phase IS DISTINCT FROM 'lobby' THEN
    IF to_regprocedure('public.required_action_items(uuid)') IS NOT NULL THEN
      v_has_to_review := cardinality(public.required_action_items(NEW.id)) > 0;
    ELSE
      -- Before 059: what the application of that time puts into a review.
      v_has_to_review := EXISTS (
        SELECT 1 FROM public.action_items a
        WHERE a.completed IS NOT TRUE
          AND a.retro_id = (SELECT source.id FROM public.retros source
                            WHERE source.team_id = NEW.team_id AND source.id <> NEW.id
                              AND source.phase = 'summary' AND source.archived_at IS NULL
                            ORDER BY source.created_at DESC, source.id DESC LIMIT 1));
    END IF;
    IF v_has_to_review THEN
      RAISE EXCEPTION 'Action item reviews are paused for maintenance. This retro has action items to review, so it waits in the lobby. Please try again later.'
        USING ERRCODE = '42501';
    END IF;
    -- The old application also lists actions that are already resolved.
    IF NEW.phase = 'review' THEN
      NEW.phase := 'write';
      NEW.config := OLD.config;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.phase = 'review' AND OLD.phase IS DISTINCT FROM 'review' THEN
    RAISE EXCEPTION 'Action item reviews are paused' USING ERRCODE = '42501';
  END IF;

  IF NEW.config -> 'previousActionReview' IS DISTINCT FROM OLD.config -> 'previousActionReview' THEN
    RAISE EXCEPTION 'Action item reviews are paused' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- Triggers fire in the order of their names: these before the guards of 062.
CREATE TRIGGER action_review_paused BEFORE INSERT OR UPDATE ON public.action_items
  FOR EACH ROW EXECUTE FUNCTION public.action_item_review_paused();
CREATE TRIGGER action_review_paused BEFORE INSERT OR UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.action_review_paused();
COMMIT;
