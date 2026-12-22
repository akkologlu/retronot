-- Reviewing an action item from the previous retro, as one transaction
-- (RN-009, RN-010). The application that is live before this migration keeps
-- working on the new schema.
--
-- Before: a decision was written by separate requests (change the action, then
-- overwrite retros.config), so concurrent or repeated requests could carry an
-- action twice or lose a decision, and "dropped" existed only in the config.
--
-- Rollout order: docs/database-readiness.md, section 10.

-- 1. How a review closed the action. NULL: not closed by a review (still open,
--    or completed on the team page). Kept on the action itself, so it does not
--    depend on the successor or on the reviewing retro still existing.
--    resolved_at stays NULL where a back-fill does not know the time.
ALTER TABLE public.action_items
  ADD COLUMN resolution text,
  ADD COLUMN resolved_at timestamptz;

ALTER TABLE public.action_items
  ADD CONSTRAINT action_items_resolution_check
    CHECK (resolution IN ('done', 'carried', 'dropped')),
  -- "done" is completed; "carried" and "dropped" never are.
  ADD CONSTRAINT action_items_resolution_matches_completed
    CHECK (resolution IS NULL OR COALESCE(completed, false) = (resolution = 'done'));

-- 2. Deleting a card no longer deletes the actions made from it: the action, its
--    outcome and its links to other retros stay, only the card is gone. Cards
--    also go when their author leaves the team (046), so this was never only
--    the author's own choice. Applies to open actions as well.
ALTER TABLE public.action_items
  DROP CONSTRAINT action_items_card_id_fkey,
  ADD CONSTRAINT action_items_card_id_fkey
    FOREIGN KEY (card_id) REFERENCES public.retro_cards (id) ON DELETE SET NULL;

-- 3. Whether a review in retros.config has the structure the application writes
--    and reads (RetroConfigSchema), with every item listed once. Never NULL:
--    whatever is missing makes it invalid.
CREATE FUNCTION public.action_review_is_valid(p_review jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    jsonb_typeof(p_review -> 'retroName') = 'string'
    AND jsonb_typeof(p_review -> 'items') = 'array'
    AND (SELECT count(*) = count(DISTINCT i.item ->> 'id')
           AND COALESCE(bool_and(COALESCE(
             jsonb_typeof(i.item -> 'id') = 'string'
             AND i.item ->> 'id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             AND jsonb_typeof(i.item -> 'content') = 'string'
             AND jsonb_typeof(i.item -> 'assignedToName') IN ('string', 'null')
             AND jsonb_typeof(i.item -> 'cardContent') IN ('string', 'null')
             AND i.item ->> 'status' IN ('pending', 'done', 'carried', 'dropped'), false)), true)
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_review -> 'items') = 'array' THEN p_review -> 'items' ELSE '[]' END) AS i(item)),
    false);
$$;

-- 4. What the data proves about an action that has no resolution yet:
--      open       no trace of a decision
--      done       completed, and no review says otherwise
--      carried    exactly one successor, in another retro of the team, and the
--                 review of that retro says "carried"; no review says otherwise
--      ambiguous  anything else: a person has to decide
--    Reviews were writable by every team member until 062, so what they say is
--    never enough on its own; it can only confirm or contradict the actions.
--    The back-fill (060), the start of a review (062) and every decision use this
--    one definition; supabase/checks/994 repeats it, to run before this migration.
CREATE FUNCTION public.action_review_evidence(p_action_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH subject AS (
    SELECT a.id, a.retro_id, COALESCE(a.completed, false) AS completed, source.team_id,
           COALESCE(source.team_id IS NOT NULL AND source.phase = 'summary', false) AS reviewable
    FROM public.action_items a
    LEFT JOIN public.retros source ON source.id = a.retro_id
    WHERE a.id = p_action_id
  ),
  claims AS (
    SELECT r.id AS reviewer, i.item ->> 'status' AS status,
           r.id <> subject.retro_id
             AND public.action_review_is_valid(r.config -> 'previousActionReview') AS valid
    FROM subject
    JOIN public.retros r ON r.team_id = subject.team_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.config #> '{previousActionReview,items}') = 'array'
           THEN r.config #> '{previousActionReview,items}' ELSE '[]' END) AS i(item)
    WHERE lower(i.item ->> 'id') = subject.id::text
  ),
  decided AS (
    SELECT array_agg(DISTINCT status) FILTER (WHERE status <> 'pending') AS statuses,
           COALESCE(bool_and(valid), true) AS valid
    FROM claims
  ),
  successors AS (
    SELECT count(*) AS n,
           bool_and(COALESCE(target.team_id = subject.team_id AND target.id <> subject.retro_id, false)
                    AND EXISTS (SELECT 1 FROM claims c WHERE c.reviewer = target.id AND c.status = 'carried')) AS confirmed
    FROM subject
    JOIN public.action_items s ON s.carried_over_from = subject.id
    LEFT JOIN public.retros target ON target.id = s.retro_id
  )
  SELECT CASE
    WHEN NOT subject.reviewable OR NOT decided.valid THEN 'ambiguous'
    WHEN successors.n = 0 AND NOT subject.completed AND decided.statuses IS NULL THEN 'open'
    WHEN successors.n = 0 AND subject.completed AND COALESCE(decided.statuses = '{done}', true) THEN 'done'
    WHEN successors.n = 1 AND NOT subject.completed AND successors.confirmed
         AND decided.statuses = '{carried}' THEN 'carried'
    ELSE 'ambiguous' END
  FROM subject, decided, successors;
$$;

-- 5. The actions a retro has to review when it leaves the lobby: the open ones of
--    the last finished retro of the team that is not archived. This is about
--    starting a review only; what is under review stays so when its retro is
--    archived, or another one finishes, afterwards.
--    "Open" is what action_review_evidence() calls open, but found for all actions
--    at once: one call per action takes far too long for a long list. The tests
--    compare both.
--    Internal: it does not check who asks.
CREATE FUNCTION public.required_action_items(p_retro_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH previous AS (
    SELECT source.id, source.team_id
    FROM public.retros r
    JOIN public.retros source ON source.team_id = r.team_id AND source.id <> r.id
    WHERE r.id = p_retro_id
      AND source.phase = 'summary'
      AND source.archived_at IS NULL
    ORDER BY source.created_at DESC, source.id DESC
    LIMIT 1
  ),
  reviews AS MATERIALIZED (
    SELECT r.config -> 'previousActionReview' AS review,
           r.id <> previous.id AND public.action_review_is_valid(r.config -> 'previousActionReview') AS valid
    FROM previous
    JOIN public.retros r ON r.team_id = previous.team_id
    WHERE jsonb_typeof(r.config #> '{previousActionReview,items}') = 'array'
  ),
  doubtful AS MATERIALIZED (
    SELECT lower(i.item ->> 'id') AS id
    FROM reviews
    CROSS JOIN LATERAL jsonb_array_elements(reviews.review -> 'items') AS i(item)
    WHERE NOT reviews.valid OR i.item ->> 'status' <> 'pending'
  )
  SELECT COALESCE(array_agg(a.id), '{}')
  FROM previous
  JOIN public.action_items a ON a.retro_id = previous.id
  WHERE a.completed IS NOT TRUE
    AND a.resolution IS NULL
    AND NOT EXISTS (SELECT 1 FROM doubtful WHERE doubtful.id = a.id::text)
    AND NOT EXISTS (SELECT 1 FROM public.action_items s WHERE s.carried_over_from = a.id);
$$;

--    The list itself, for members and the owner of the team. Anyone else gets an
--    empty one, also someone who left the team and still moderates the retro.
CREATE FUNCTION public.reviewable_action_items(p_retro_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN EXISTS (
      SELECT 1 FROM public.retros r
      WHERE r.id = p_retro_id
        AND (EXISTS (SELECT 1 FROM public.team_members tm
                     WHERE tm.team_id = r.team_id AND tm.user_id = auth.uid())
          OR EXISTS (SELECT 1 FROM public.teams t
                     WHERE t.id = r.team_id AND t.owner_id = auth.uid())))
    THEN public.required_action_items(p_retro_id) ELSE '{}' END;
$$;

--    Whether there is anything to review, for the guard of 062. Only the moderator
--    gets the real answer, wherever they are now; to anyone else it is "yes".
CREATE FUNCTION public.action_review_is_required(p_retro_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.retros r
    WHERE r.id = p_retro_id
      AND COALESCE(r.moderator_id, r.created_by) = auth.uid()
      AND cardinality(public.required_action_items(r.id)) = 0);
$$;

-- 6. One decision, one transaction.
--
-- SECURITY DEFINER because clients must not write these columns themselves
-- (migration 062), so every rule is checked here: the caller, team membership,
-- the moderator, the phase, and that the action belongs to another, finished
-- retro of the same team. The review in retros.config only says which items are
-- being reviewed. A status in it is never turned into a resolution.
--
-- Locks, always in this order: the reviewing retro, then the action. The first
-- serialises decisions, phase changes and moderator changes of one retro; the
-- second serialises two retros that review the same action.
--
-- Returns {status, applied, conflict, config}: `status` is the outcome on
-- record, `applied` whether this call made it, `conflict` whether it differs
-- from the decision asked for. A conflict changes no action; it only corrects
-- the review's copy, so that a review never gets stuck on an action that was
-- closed elsewhere. Where the data is ambiguous the call fails and changes
-- nothing, until a person has settled it (docs/database-readiness.md, section 10).
CREATE FUNCTION public.resolve_previous_action_item(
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

REVOKE ALL ON FUNCTION public.action_review_is_valid(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.action_review_evidence(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.required_action_items(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reviewable_action_items(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.action_review_is_required(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.resolve_previous_action_item(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.action_review_is_valid(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reviewable_action_items(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.action_review_is_required(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_previous_action_item(uuid, uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
