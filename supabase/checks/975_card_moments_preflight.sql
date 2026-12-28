-- Read-only: may migrations 086 to 088 (card looks, "Same here", secret votes, volunteers) be applied?
-- Run it in the SQL editor before the first of them, and again after the last.
--
-- blocker: do not apply. review: look at it first. info: for the record.
WITH needed (migrations, name) AS (VALUES ('074', 'takes_part_in_retro(uuid, uuid)'), ('074', 'still_takes_part(uuid, uuid)'), ('064', 'my_retro_ids()'),
  ('064', 'my_participant_ids()'), ('075', 'guard_action_items()'), ('077', 'board_cards_themed(uuid)'), ('080', 'playful_offers()'), ('083', 'may_see_retro(uuid)')),
ours (migration, kind, name) AS (VALUES
  ('086', 'column', 'effect'), ('086', 'column', 'sticker'), ('086', 'column', 'kind'), ('086', 'column', 'same_here'), ('086', 'column', 'same_rev'), ('086', 'column', 'shown_author'),
  ('086', 'table', 'retro_card_same'), ('086', 'table', 'retro_signals_rev'),
  ('086', 'function', 'board_cards_styled(uuid)'), ('086', 'function', 'save_card(uuid, text, text, text, text, text)'), ('086', 'function', 'set_same_here(uuid, boolean)'),
  ('086', 'function', 'publish_same_here(uuid)'), ('086', 'function', 'reveal_myself(uuid, timestamptz)'), ('086', 'function', 'take_shown_authors_off()'),
  ('087', 'function', 'my_counted_retro_ids()'), ('087', 'function', 'first_topic(uuid)'), ('087', 'function', 'set_first_topic()'),
  ('088', 'function', 'volunteer_for_action(uuid)')),
state AS (
  SELECT o.migration, count(*) AS wanted, count(*) FILTER (WHERE CASE o.kind
    WHEN 'column' THEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.retro_cards') AND a.attname = o.name AND NOT a.attisdropped)
    WHEN 'table' THEN to_regclass('public.' || o.name) IS NOT NULL ELSE to_regprocedure('public.' || o.name) IS NOT NULL END) AS found
  FROM ours o GROUP BY o.migration
)
SELECT 'H-01' AS check_id, 'blocker' AS severity, 'Migrations 064, 074, 075, 077, 080 and 083 are in place' AS what,
  CASE WHEN count(*) FILTER (WHERE to_regprocedure('public.' || name) IS NULL) = 0 THEN 'ok' ELSE 'STOP' END AS status,
  coalesce('missing: ' || string_agg(migrations || ' ' || name, ', ') FILTER (WHERE to_regprocedure('public.' || name) IS NULL), 'all there') AS details
FROM needed
UNION ALL
SELECT 'H-02', 'blocker', 'The cards cannot be read or changed as a whole table (070)',
  CASE WHEN bool_or(has_table_privilege(r.rolname, 'public.retro_cards', p)) THEN 'STOP' ELSE 'ok' END,
  coalesce(string_agg(r.rolname || ' ' || p, ', ') FILTER (WHERE has_table_privilege(r.rolname, 'public.retro_cards', p)), 'closed')
FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT', 'UPDATE']) AS p WHERE r.rolname IN ('anon', 'authenticated')
UNION ALL
SELECT 'H-03', 'review', 'Migration ' || migration || ' is there completely or not at all',
  CASE WHEN found IN (0, wanted) THEN 'ok' ELSE 'LOOK' END,
  CASE found WHEN 0 THEN 'not applied' WHEN wanted THEN 'applied' ELSE found || ' of ' || wanted || ' parts: something with these names exists already' END
FROM state
UNION ALL
SELECT 'H-04', 'blocker', 'One rule decides who reads votes', CASE WHEN count(*) = 1 AND bool_and(p.polname = 'Participants can view votes') THEN 'ok' ELSE 'STOP' END,
  coalesce(string_agg(p.polname, ', '), 'none')
FROM pg_policy p WHERE p.polrelid = to_regclass('public.retro_votes') AND p.polcmd IN ('r', '*')
UNION ALL
SELECT 'H-05', 'review', 'No retro is voting right now (087: pages of the application before it would show wrong totals)',
  CASE WHEN count(*) = 0 THEN 'ok' ELSE 'LOOK' END, count(*) || ' voting, ' || count(*) FILTER (WHERE r.phase_started_at > now() - interval '2 hours') || ' of them since less than two hours'
FROM public.retros r WHERE r.phase = 'vote' AND r.archived_at IS NULL
UNION ALL
SELECT 'H-06', 'info', 'Requests that hold these tables right now for more than 5 seconds', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'LOOK' END,
  count(DISTINCT a.pid) || ' found; the migrations wait 5 seconds and then change nothing'
FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation IN (to_regclass('public.retros'), to_regclass('public.retro_cards'), to_regclass('public.retro_votes')) AND a.pid <> pg_backend_pid() AND a.xact_start < now() - interval '5 seconds'
UNION ALL
SELECT 'H-07', 'info', 'Cards, votes and open actions without a person (for the comparison afterwards)', 'info',
  (SELECT count(*) FROM public.retro_cards) || ' cards, ' || (SELECT count(*) FROM public.retro_votes) || ' votes, '
  || (SELECT count(*) FROM public.action_items a WHERE a.assigned_to_user_id IS NULL AND a.completed IS NOT TRUE) || ' actions'
ORDER BY 1, 3;
