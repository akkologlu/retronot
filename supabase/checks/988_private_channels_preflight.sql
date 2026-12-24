-- ============================================================================
-- 988_private_channels_preflight.sql
--
-- Read-only look at a database before and after migration 073. One SELECT. It
-- returns counts and names of database objects, no contents and no names of
-- people.
--
-- The first row is the answer:
--   GO        : 073 can run now
--   IN PLACE  : 073 is already there, completely
--   LOOK      : one of its rules is missing or different. Running 073 again repairs it.
--   STOP      : something 073 builds on is missing, or realtime.messages has other
--               rules, which could let more people in; do not run it
--
-- It cannot see the setting "Allow public access" of Realtime. That is in the
-- dashboard: Realtime > Settings.
-- ============================================================================
WITH
needed (object, there) AS (
  VALUES
    ('table realtime.messages', to_regclass('realtime.messages') IS NOT NULL),
    ('row level security on realtime.messages',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('realtime.messages')), false)),
    ('function realtime.topic()', to_regprocedure('realtime.topic()') IS NOT NULL),
    -- 064. The rules are only as good as this function: it answers about the caller alone.
    ('function public.my_retro_ids(), for the caller only', COALESCE((
      SELECT prosecdef AND prosrc LIKE '%retro_participants%' AND prosrc LIKE '%user_id = (SELECT auth.uid())%'
        AND has_function_privilege('authenticated', oid, 'EXECUTE')
      FROM pg_proc WHERE oid = to_regprocedure('public.my_retro_ids()')), false)),
    ('one row for each participant of a retro', EXISTS (
      SELECT 1 FROM pg_index i WHERE i.indrelid = to_regclass('public.retro_participants') AND i.indisunique AND i.indisvalid
        AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
             WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)) = ARRAY['retro_id', 'user_id'])),
    ('trigger that takes people who leave a team out of its retros', EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.team_members')
        AND tgname = 'trg_cleanup_retro_participants_on_leave' AND tgenabled IN ('O', 'A')))
),
rules AS (
  SELECT p.polname, p.polcmd, p.polpermissive
    AND p.polroles = ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'authenticated')]
    AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_policy'::regclass AND d.objid = p.oid
                AND d.refobjid = to_regprocedure('public.my_retro_ids()'))
    AND x.e LIKE '%topic()%' AND x.e LIKE '%''retro:''%' AND x.e LIKE '%broadcast%' AND x.e LIKE '%presence%'
    AND x.e !~ ' OR ' AS good
  FROM pg_policy p, LATERAL (SELECT pg_get_expr(COALESCE(p.polqual, p.polwithcheck), p.polrelid) AS e) x
  WHERE p.polrelid = to_regclass('realtime.messages')
),
expected (name, cmd) AS (
  VALUES ('Participants can listen to their retro', 'r'), ('Participants can send to their retro', 'a')
),
parts AS (
  SELECT 'rule "' || e.name || '"' AS object, r.polname IS NOT NULL AS there, COALESCE(r.polcmd = e.cmd::"char" AND r.good, false) AS good
  FROM expected e LEFT JOIN rules r ON r.polname = e.name
),
others AS (SELECT polname FROM rules WHERE polname NOT IN (SELECT name FROM expected)),
answer AS (
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM needed WHERE NOT there) OR EXISTS (SELECT 1 FROM others) THEN 'STOP'
    WHEN NOT EXISTS (SELECT 1 FROM parts WHERE there) THEN 'GO'
    WHEN EXISTS (SELECT 1 FROM parts WHERE NOT there OR NOT good) THEN 'LOOK'
    ELSE 'IN PLACE' END AS status
)
SELECT object, status FROM (
  SELECT 0 AS position, 'migration 073' AS object, status FROM answer
  UNION ALL SELECT 1, object, CASE WHEN there THEN 'ok' ELSE 'missing' END FROM needed
  UNION ALL SELECT 2, object, CASE WHEN NOT there THEN 'not there' WHEN good THEN 'ok' ELSE 'different' END FROM parts
  UNION ALL SELECT 3, 'other rule on realtime.messages: ' || polname, 'look at it first' FROM others
  -- Open pages with a retro each hold several. 0: nobody is connected right now.
  UNION ALL SELECT 4, 'live subscriptions right now',
    CASE WHEN to_regclass('realtime.subscription') IS NULL OR NOT has_table_privilege(to_regclass('realtime.subscription'), 'SELECT') THEN 'not visible'
         ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM realtime.subscription', false, true, '')))[1]::text END
) r ORDER BY position, object;
