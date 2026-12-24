-- Is somebody using the application right now? Read-only, changes nothing.
-- Run it before a release that shuts out open pages, twice, five minutes apart.
-- Returns numbers only: no names, texts or ids.
--
-- A page of a retro reports every 20 seconds, in every phase; browsers slow that
-- down to once a minute for a tab in the background. Three minutes allow for that.
--
-- It does not see: a sleeping computer or a frozen tab, which goes on where it
-- stopped; members who look at the dashboard or a team page; an edit of a card,
-- which has no time of its own; and somebody who opens a retro a minute later.
WITH seen (check_id, what, n, newest) AS (
  SELECT 'A-01', 'people with a retro open: reported in the last 3 minutes', count(DISTINCT user_id), max(last_seen_at)
    FROM public.retro_presence WHERE last_seen_at > now() - interval '3 minutes'
  UNION ALL
  SELECT 'A-02', 'retros that are open somewhere, in any phase', count(DISTINCT retro_id), max(last_seen_at)
    FROM public.retro_presence WHERE last_seen_at > now() - interval '3 minutes'
  UNION ALL
  SELECT 'A-03', 'retros with something new in the last 30 minutes: phase, card, vote, group, action or participant',
    count(DISTINCT retro_id), max(at)
    FROM (
      SELECT id AS retro_id, phase_started_at AS at FROM public.retros
      UNION ALL SELECT id, created_at FROM public.retros
      UNION ALL SELECT retro_id, created_at FROM public.retro_cards
      UNION ALL SELECT retro_id, created_at FROM public.retro_votes
      UNION ALL SELECT retro_id, created_at FROM public.retro_groups
      UNION ALL SELECT retro_id, created_at FROM public.action_items
      UNION ALL SELECT retro_id, resolved_at FROM public.action_items
      UNION ALL SELECT retro_id, joined_at FROM public.retro_participants
    ) e WHERE at > now() - interval '30 minutes'
  UNION ALL
  SELECT 'A-04', 'retros under way: neither finished nor archived, and moved within the last 12 hours', count(*), max(phase_started_at)
    FROM public.retros WHERE phase NOT IN ('lobby', 'summary') AND archived_at IS NULL AND phase_started_at > now() - interval '12 hours'
  UNION ALL
  SELECT 'A-05', 'for information: retros left in the middle, not moved for more than 12 hours', count(*), max(phase_started_at)
    FROM public.retros WHERE phase NOT IN ('lobby', 'summary') AND archived_at IS NULL
      AND (phase_started_at IS NULL OR phase_started_at <= now() - interval '12 hours')
)
SELECT 'A-00' AS check_id,
  CASE WHEN bool_or(n > 0) FILTER (WHERE check_id IN ('A-01', 'A-02', 'A-03')) THEN 'WAIT: somebody is there'
       WHEN bool_or(n > 0) FILTER (WHERE check_id = 'A-04') THEN 'ASK: a retro was under way today, nobody has it open'
       ELSE 'QUIET' END AS what,
  NULL::bigint AS n, NULL::timestamptz AS newest
FROM seen
UNION ALL SELECT check_id, what, n, newest FROM seen
ORDER BY check_id;
