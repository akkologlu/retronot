-- Clients can no longer go around the review through the API.
--
-- The application from before 059 cannot decide anything any more once this is
-- applied. Keep it that way: if that application has to come back, pause reviews
-- instead of dropping these triggers (docs/database-readiness.md, section 10).
--
-- Like guard_moderator_id (058), both functions must stay SECURITY INVOKER:
-- current_user is a client role only when the change comes from the API, not
-- from a SECURITY DEFINER function or a foreign key action.

CREATE FUNCTION public.guard_action_item_resolution()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP <> 'INSERT' AND OLD.resolution IS NOT NULL THEN
      RAISE EXCEPTION 'This action item was closed in a retro review'
        USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' AND (NEW.resolution IS NOT NULL OR NEW.resolved_at IS NOT NULL
                             OR NEW.carried_over_from IS NOT NULL) THEN
      RAISE EXCEPTION 'Action items are carried over through resolve_previous_action_item'
        USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.resolution IS NOT NULL OR NEW.resolved_at IS NOT NULL
                             OR NEW.carried_over_from IS DISTINCT FROM OLD.carried_over_from
                             OR NEW.retro_id IS DISTINCT FROM OLD.retro_id) THEN
      RAISE EXCEPTION 'Action items are resolved through resolve_previous_action_item'
        USING ERRCODE = '42501';
    END IF;
    -- The application from before 059 completes the action first, and then writes
    -- the review. Its second request is refused, so the first one has to be too.
    -- Only the moderator can make it; nothing tells it apart from the moderator
    -- completing the action on the team page.
    IF TG_OP = 'UPDATE' AND NEW.completed AND OLD.completed IS NOT TRUE AND EXISTS (
         SELECT 1 FROM public.retros r
         WHERE r.phase = 'review'
           AND COALESCE(r.moderator_id, r.created_by) = auth.uid()
           AND r.config @> jsonb_build_object('previousActionReview', jsonb_build_object('items',
                 jsonb_build_array(jsonb_build_object('id', OLD.id, 'status', 'pending'))))) THEN
      RAISE EXCEPTION 'This action item is part of the review you are moderating. Decide it there.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_action_item_resolution
  BEFORE INSERT OR UPDATE OR DELETE ON public.action_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_action_item_resolution();

-- Whether a review may start like this: intact, every item pending and with its
-- current text, and exactly the actions this retro has to review now, in any
-- order. One that is missing would never be offered again: the next retro only
-- looks at the one before it. The names are for display and are not checked.
CREATE FUNCTION public.action_review_can_start(p_retro_id uuid, p_review jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Both sides as one {id: text} object: equal means the same actions with the
  -- same texts. Ids are distinct in a valid review. Without a join, because
  -- comparing action by action takes seconds for a long list.
  SELECT CASE WHEN public.action_review_is_valid(p_review) THEN COALESCE(
    (SELECT bool_and(i.item ->> 'status' = 'pending')
              AND jsonb_object_agg(i.item ->> 'id', i.item ->> 'content')
                = (SELECT jsonb_object_agg(a.id::text, a.content)
                   FROM public.action_items a WHERE a.id = ANY (required.ids))
     FROM jsonb_array_elements(p_review -> 'items') AS i(item))
    AND p_review ->> 'retroName' = (
      SELECT source.name
      FROM public.action_items a
      JOIN public.retros source ON source.id = a.retro_id
      WHERE a.id = required.ids[1]),
    false) ELSE false END
  FROM (SELECT public.reviewable_action_items(p_retro_id) AS ids OFFSET 0) AS required;
$$;

REVOKE ALL ON FUNCTION public.action_review_can_start(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.action_review_can_start(uuid, jsonb) TO authenticated;

-- The retro row decides who reviews (created_by when moderator_id is NULL),
-- what is reviewed (config, team_id, and created_at: which retro is the
-- previous one) and when (phase).
CREATE FUNCTION public.guard_action_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_is_moderator boolean;
  v_starts boolean;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.phase IS DISTINCT FROM 'lobby' OR COALESCE(NEW.config ? 'previousActionReview', false) THEN
      RAISE EXCEPTION 'A retro starts in the lobby, without an action item review'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  v_is_moderator := COALESCE(OLD.moderator_id, OLD.created_by) IS NOT DISTINCT FROM auth.uid();
  v_starts := OLD.phase IS NOT DISTINCT FROM 'lobby' AND NEW.phase IS NOT DISTINCT FROM 'review';

  IF NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.team_id IS DISTINCT FROM OLD.team_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The creator and the team of a retro cannot be changed, nor its creation time'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.phase IS DISTINCT FROM OLD.phase THEN
    IF NOT v_is_moderator THEN
      RAISE EXCEPTION 'Only the moderator can change the phase' USING ERRCODE = '42501';
    END IF;
    IF NEW.phase IS NOT DISTINCT FROM 'lobby' THEN
      RAISE EXCEPTION 'A retro cannot return to the lobby' USING ERRCODE = '42501';
    END IF;
    -- Leaving a review: all decided. A review that cannot be read is not.
    IF OLD.phase = 'review'
       AND (NOT public.action_review_is_valid(OLD.config -> 'previousActionReview')
         OR OLD.config @> '{"previousActionReview": {"items": [{"status": "pending"}]}}') THEN
      RAISE EXCEPTION 'Review all action items before continuing' USING ERRCODE = '42501';
    END IF;
    -- Going back to a review: only from the phase after it, and only if there
    -- was one. Its items are not checked again: they were when it started.
    IF NEW.phase = 'review' AND NOT v_starts
       AND (OLD.phase IS DISTINCT FROM 'write'
         OR NOT public.action_review_is_valid(OLD.config -> 'previousActionReview')) THEN
      RAISE EXCEPTION 'This retro cannot go back to an action item review' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Leaving the lobby without a review: only if there is nothing to review.
  IF OLD.phase IS NOT DISTINCT FROM 'lobby' AND NEW.phase IS DISTINCT FROM 'lobby' AND NOT v_starts
     AND public.action_review_is_required(NEW.id) THEN
    RAISE EXCEPTION 'The previous retro has action items to review first. A member of the team has to start that review; if you are one, reload and try again.'
      USING ERRCODE = '42501';
  END IF;

  -- A review is written once, when the moderator leaves the lobby.
  IF v_starts AND NOT public.action_review_can_start(NEW.id, NEW.config -> 'previousActionReview')
     OR NOT v_starts AND NEW.config -> 'previousActionReview' IS DISTINCT FROM OLD.config -> 'previousActionReview' THEN
    RAISE EXCEPTION 'The action items changed. Reload and try again. (A review can only be changed by deciding its items, and starts with all open action items of the previous retro.)'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_action_review
  BEFORE INSERT OR UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.guard_action_review();

NOTIFY pgrst, 'reload schema';
