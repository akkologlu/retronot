-- ============================================================================
-- 994_action_item_review_preflight.sql
--
-- Read-only look at existing action item reviews, before and after migrations
-- 059-062. One SELECT; works with and without those migrations. It returns
-- counts and up to 20 ids per finding, never contents, names or addresses.
-- See docs/database-readiness.md, section 10, for what to do with each finding.
--
-- severity
--   blocks 061 : migration 061 fails until a person has settled these rows
--   decide     : not proven; no migration and no request resolves these rows
--   info       : what the back-fill (060) will do, or harmless
--
-- The rules are those of action_review_is_valid() and action_review_evidence()
-- in 059, repeated here because this has to run before 059. The tests compare
-- both (supabase/tests/migrations.test.ts); change them together.
-- ============================================================================
WITH
actions AS (
  -- resolution is read through JSON so that this also runs before 059.
  SELECT a.id, a.retro_id, a.carried_over_from, COALESCE(a.completed, false) AS completed,
         to_jsonb(a) ->> 'resolution' AS resolution, r.team_id,
         COALESCE(r.team_id IS NOT NULL AND r.phase = 'summary', false) AS reviewable
  FROM public.action_items a
  LEFT JOIN public.retros r ON r.id = a.retro_id
),
reviews AS (
  SELECT r.id, r.team_id, r.phase, r.config -> 'previousActionReview' AS review,
         CASE WHEN jsonb_typeof(r.config #> '{previousActionReview,items}') = 'array'
              THEN r.config #> '{previousActionReview,items}' ELSE '[]' END AS items
  FROM public.retros r
  WHERE jsonb_typeof(r.config) = 'object' AND r.config ? 'previousActionReview'
),
checked AS (
  SELECT v.*, COALESCE(
    jsonb_typeof(v.review -> 'retroName') = 'string'
    AND jsonb_typeof(v.review -> 'items') = 'array'
    AND (SELECT count(*) = count(DISTINCT i.item ->> 'id')
           AND COALESCE(bool_and(COALESCE(
             jsonb_typeof(i.item -> 'id') = 'string'
             AND i.item ->> 'id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             AND jsonb_typeof(i.item -> 'content') = 'string'
             AND jsonb_typeof(i.item -> 'assignedToName') IN ('string', 'null')
             AND jsonb_typeof(i.item -> 'cardContent') IN ('string', 'null')
             AND i.item ->> 'status' IN ('pending', 'done', 'carried', 'dropped'), false)), true)
         FROM jsonb_array_elements(v.items) AS i(item)),
    false) AS valid
  FROM reviews v
),
entries AS (
  SELECT v.id AS reviewer, v.team_id, v.valid, lower(i.item ->> 'id') AS item_id, i.item ->> 'status' AS status
  FROM checked v CROSS JOIN LATERAL jsonb_array_elements(v.items) AS i(item)
),
claims AS (
  -- What the reviews of its own team say about an action.
  SELECT a.id, e.reviewer, e.status, e.valid AND e.reviewer <> a.retro_id AS valid
  FROM entries e JOIN actions a ON a.id::text = e.item_id AND a.team_id = e.team_id
),
decided AS (
  SELECT id, bool_and(valid) AS valid,
         COALESCE(array_agg(DISTINCT status) FILTER (WHERE status <> 'pending'), '{}') AS statuses
  FROM claims GROUP BY id
),
successors AS (
  SELECT o.id, count(*) AS n,
         bool_and(COALESCE(o.reviewable AND s.team_id = o.team_id AND s.retro_id <> o.retro_id, false)) AS fits,
         bool_and(EXISTS (SELECT 1 FROM claims c
                          WHERE c.id = o.id AND c.reviewer = s.retro_id AND c.status = 'carried')) AS confirmed
  FROM actions s JOIN actions o ON o.id = s.carried_over_from
  GROUP BY o.id
),
state AS (
  SELECT a.id, a.completed, a.resolution, COALESCE(d.statuses, '{}') AS statuses, COALESCE(d.valid, true) AS valid,
         COALESCE(s.n, 0) AS successors, COALESCE(s.fits, true) AS fits, COALESCE(s.confirmed, true) AS confirmed
  FROM actions a
  LEFT JOIN decided d ON d.id = a.id
  LEFT JOIN successors s ON s.id = a.id
  WHERE d.id IS NOT NULL OR s.id IS NOT NULL
),
unresolved AS (
  SELECT * FROM state WHERE resolution IS NULL
),
findings (check_id, id) AS (
  SELECT 'P-01', id FROM state WHERE successors > 1
  UNION ALL
  SELECT 'P-02', id FROM unresolved WHERE completed AND successors > 0
  UNION ALL
  SELECT 'P-03', id FROM unresolved
  WHERE cardinality(statuses) > 1 OR (successors > 0 AND NOT statuses <@ '{carried}')
  UNION ALL
  SELECT 'P-04', id FROM unresolved WHERE completed AND statuses && '{dropped,carried}'
  UNION ALL
  SELECT 'P-05', id FROM unresolved WHERE NOT completed AND successors = 0 AND statuses = '{carried}'
  UNION ALL
  SELECT 'P-06', id FROM unresolved WHERE NOT fits
  UNION ALL
  SELECT 'P-07', id FROM checked WHERE NOT valid
  UNION ALL
  SELECT DISTINCT 'P-08', a.id
  FROM entries e JOIN actions a ON a.id::text = e.item_id
  WHERE NOT COALESCE(a.reviewable AND a.team_id = e.team_id AND a.retro_id <> e.reviewer, false)
  UNION ALL
  SELECT 'P-09', id FROM unresolved WHERE NOT completed AND successors = 0 AND statuses = '{done}'
  UNION ALL
  SELECT 'P-10', id FROM unresolved
  WHERE NOT completed AND successors = 1 AND fits AND confirmed AND valid AND statuses = '{carried}'
  UNION ALL
  SELECT 'P-11', id FROM unresolved WHERE NOT completed AND successors = 0 AND statuses = '{dropped}'
  UNION ALL
  SELECT 'P-12', id FROM public.retros WHERE phase = 'review' -- also without a review: pausing counts them too
  UNION ALL
  SELECT 'P-13', id FROM unresolved WHERE successors > 0 AND NOT confirmed
  UNION ALL
  SELECT DISTINCT 'P-14', e.reviewer FROM entries e
  WHERE e.valid AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.id::text = e.item_id)
  UNION ALL
  SELECT 'P-15', id FROM unresolved WHERE NOT valid
  UNION ALL
  SELECT 'P-16', id FROM actions WHERE team_id IS NULL
),
catalog (check_id, severity, finding) AS (
  VALUES
    ('P-01', 'blocks 061', 'action carried over more than once'),
    ('P-02', 'decide', 'completed, but also carried over'),
    ('P-03', 'decide', 'reviews, or a review and a successor, disagree'),
    ('P-04', 'decide', 'a review says "dropped" or "carried", but the action is completed'),
    ('P-05', 'decide', 'a review says "carried", but there is no successor'),
    ('P-06', 'decide', 'successor in another team, in the same retro or without a retro, or of an unfinished retro'),
    ('P-07', 'decide', 'retro whose review is malformed, or lists an item twice'),
    ('P-08', 'decide', 'reviewed action of another team, of an unfinished retro, of the same retro or without a retro'),
    ('P-09', 'decide', 'a review says "done", but the action is open'),
    ('P-10', 'info', '060 will mark as carried: link and review agree'),
    ('P-11', 'decide', 'a review says "dropped"; there is no other record of it'),
    ('P-12', 'info', 'retro in its review phase right now'),
    ('P-13', 'decide', 'successor, but the review of its retro does not say "carried"'),
    ('P-14', 'info', 'retro whose review lists an action that no longer exists'),
    ('P-15', 'decide', 'action listed by a malformed review, or by the review of its own retro'),
    ('P-16', 'info', 'action without a retro or a team; it is never reviewed')
)
SELECT c.check_id, c.severity, c.finding, count(f.id) AS rows,
       (array_agg(f.id ORDER BY f.id) FILTER (WHERE f.id IS NOT NULL))[1:20] AS sample_ids
FROM catalog c LEFT JOIN findings f ON f.check_id = c.check_id
GROUP BY c.check_id, c.severity, c.finding
ORDER BY c.check_id;
