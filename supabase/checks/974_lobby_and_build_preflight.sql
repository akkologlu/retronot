-- Read-only: may migrations 089 and 090 (the rocket while writing; one word and "last time" in the lobby) be applied?
-- Run it in the SQL editor before the first of them, and again after the last.
--
-- blocker: do not apply. review: look at it first. info: for the record.
WITH needed (migrations, name) AS (VALUES ('074', 'takes_part_in_retro(uuid, uuid)'), ('074', 'still_takes_part(uuid, uuid)'), ('083', 'may_see_retro(uuid)'),
  ('080', 'playful_offers()'), ('080', 'playful_state(uuid, text[], uuid[])')),
ours (migration, kind, name) AS (VALUES
  ('089', 'table', 'retro_builds'), ('089', 'function', 'build_reached(uuid, integer)'), ('089', 'function', 'start_build()'), ('089', 'function', 'keep_build()'), ('089', 'function', 'build_stage(uuid)'), ('089', 'function', 'build_step(public.retros)'),
  ('090', 'column', 'words'), ('090', 'table', 'retro_words'), ('090', 'table', 'retro_words_rev'), ('090', 'function', 'count_words(uuid)'), ('090', 'function', 'write_words()'),
  ('090', 'function', 'my_word(uuid)'), ('090', 'function', 'choose_word(uuid, text)'), ('090', 'function', 'publish_words(uuid)'), ('090', 'function', 'delete_expired_words()'),
  ('090', 'function', 'team_recap(uuid)'), ('090', 'function', 'recap_text(text)')),
state AS (
  SELECT o.migration, count(*) AS wanted, count(*) FILTER (WHERE CASE o.kind
    WHEN 'column' THEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.retros') AND a.attname = o.name AND NOT a.attisdropped)
    WHEN 'table' THEN to_regclass('public.' || o.name) IS NOT NULL ELSE to_regprocedure('public.' || o.name) IS NOT NULL END) AS found
  FROM ours o GROUP BY o.migration
)
SELECT 'L-01' AS check_id, 'blocker' AS severity, 'Migrations 074, 080 and 083 are in place' AS what,
  CASE WHEN count(*) FILTER (WHERE to_regprocedure('public.' || name) IS NULL) = 0 THEN 'ok' ELSE 'STOP' END AS status,
  coalesce('missing: ' || string_agg(migrations || ' ' || name, ', ') FILTER (WHERE to_regprocedure('public.' || name) IS NULL), 'all there') AS details
FROM needed
UNION ALL
SELECT 'L-02', 'blocker', 'pg_cron is there (090 deletes the words of forgotten lobbies with it)',
  CASE WHEN to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL THEN 'ok' ELSE 'STOP' END,
  CASE WHEN to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL THEN 'installed' ELSE 'turn it on under Database > Extensions first' END
UNION ALL
SELECT 'L-03', 'review', 'Migration ' || migration || ' is there completely or not at all',
  CASE WHEN found IN (0, wanted) THEN 'ok' ELSE 'LOOK' END,
  CASE found WHEN 0 THEN 'not applied' WHEN wanted THEN 'applied' ELSE found || ' of ' || wanted || ' parts: something with these names exists already' END
FROM state
UNION ALL
SELECT 'L-04', 'info', 'Retros in the lobby and retros that write right now (those that write have no rocket)', 'info',
  count(*) FILTER (WHERE r.phase = 'lobby') || ' in the lobby, ' || count(*) FILTER (WHERE r.phase = 'write') || ' writing'
FROM public.retros r WHERE r.archived_at IS NULL
UNION ALL
SELECT 'L-05', 'info', 'Requests that hold these tables right now for more than 5 seconds', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'LOOK' END,
  count(DISTINCT a.pid) || ' found; the migrations wait 5 seconds and then change nothing'
FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation IN (to_regclass('public.retros'), to_regclass('public.retro_cards')) AND a.pid <> pg_backend_pid() AND a.xact_start < now() - interval '5 seconds'
UNION ALL
SELECT 'L-06', 'info', 'Retros and cards (for the comparison afterwards)', 'info',
  (SELECT count(*) FROM public.retros) || ' retros, ' || (SELECT count(*) FROM public.retro_cards) || ' cards'
ORDER BY 1, 3;
