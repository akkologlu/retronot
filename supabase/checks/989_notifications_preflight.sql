-- ============================================================================
-- 989_notifications_preflight.sql
--
-- Read-only look at a database before and after migration 072. One SELECT. It
-- returns counts and names of database objects, never contents, names of people,
-- addresses of browsers or keys.
--
-- The first row is the answer:
--   GO        : 072 can run now
--   IN PLACE  : 072 is already there, completely
--   LOOK      : some of it is there, or it is more open than 072 leaves it.
--               Running 072 again repairs both.
--   STOP      : something 072 builds on is missing; do not run it
-- ============================================================================
WITH
needed (object, there) AS (
  VALUES
    ('table public.users', to_regclass('public.users') IS NOT NULL),
    ('table public.teams', to_regclass('public.teams') IS NOT NULL),
    ('table public.team_members', to_regclass('public.team_members') IS NOT NULL),
    ('table public.retros', to_regclass('public.retros') IS NOT NULL),
    ('column retros.archived_at', EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.retros') AND attname = 'archived_at' AND NOT attisdropped)),
    ('function public.is_team_member(uuid)', to_regprocedure('public.is_team_member(uuid)') IS NOT NULL),
    -- The default of retros.created_at is only the right time in UTC, and only a new retro is announced.
    ('time zone UTC', current_setting('TimeZone') IN ('UTC', 'Etc/UTC', 'GMT')),
    ('pg_cron, installed or available', to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL
      OR EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron')),
    ('function auth.uid()', to_regprocedure('auth.uid()') IS NOT NULL),
    ('function auth.jwt()', to_regprocedure('auth.jwt()') IS NOT NULL),
    ('table auth.sessions, readable for the owner of the functions',
      COALESCE(has_table_privilege(current_user, to_regclass('auth.sessions'), 'SELECT'), false))
),
-- Privileges the API role "authenticated" has after 072; "anon" has none.
new_tables (name, allowed) AS (
  VALUES
    ('push_subscriptions', ''), ('push_sender', ''), ('retro_notifications', ''),
    ('notification_settings', 'SELECT'), ('team_notification_mutes', 'DELETE,INSERT,SELECT')
),
table_states AS (
  SELECT 'table public.' || n.name AS object, c.oid IS NOT NULL AS there,
    c.relrowsecurity
    AND n.allowed = COALESCE((SELECT string_agg(p, ',' ORDER BY p) FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
                              WHERE has_table_privilege('authenticated', c.oid, p)), '')
    AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
                    WHERE has_table_privilege('anon', c.oid, p))
    -- Its other column, tested_at, is only for the function that limits the tests.
    AND (n.name <> 'notification_settings' OR NOT EXISTS (
      SELECT 1 FROM pg_attribute a, unnest(ARRAY['INSERT', 'UPDATE']) p
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege('authenticated', c.oid, a.attnum, p) <> (a.attname IN ('user_id', 'enabled', 'prompt_dismissed_at'))
    )) AS closed
  FROM new_tables n LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || n.name)
),
new_functions (signature, callable) AS (
  VALUES
    ('is_push_endpoint(text)', false), ('assert_push_sender(text)', false),
    ('save_push_subscription(text,text,text)', true), ('remove_push_subscription(text,text,text)', true),
    ('claim_retro_notification(text,uuid)', true), ('claim_test_notification(text,text)', true),
    ('drop_push_subscriptions(text,uuid[])', true), ('delete_inactive_push_subscriptions()', false)
),
function_states AS (
  SELECT 'function public.' || n.signature AS object, p.oid IS NOT NULL AS there,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') = n.callable
    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AS closed
  FROM new_functions n LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || n.signature)
),
-- Through query_to_xml, here and below, so that this also runs before the tables exist.
job_state AS (
  SELECT 'daily job delete-inactive-push-subscriptions' AS object, j.n > 0 AS there, j.n = 1 AS closed
  FROM (SELECT CASE WHEN to_regclass('cron.job') IS NULL THEN 0
    ELSE (xpath('/row/n/text()', query_to_xml($q$SELECT count(*) AS n FROM cron.job
           WHERE jobname = 'delete-inactive-push-subscriptions' AND active$q$, false, true, '')))[1]::text::int END AS n) j
),
parts AS (SELECT * FROM table_states UNION ALL SELECT * FROM function_states UNION ALL SELECT * FROM job_state),
counts (object, name) AS (
  VALUES ('saved browsers', 'push_subscriptions'), ('announced retros', 'retro_notifications'), ('sender secret (1: notifications are on)', 'push_sender')
),
answer AS (
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM needed WHERE NOT there) THEN 'STOP'
    WHEN NOT EXISTS (SELECT 1 FROM parts WHERE there) THEN 'GO'
    WHEN EXISTS (SELECT 1 FROM parts WHERE NOT there OR closed IS NOT TRUE) THEN 'LOOK'
    ELSE 'IN PLACE' END AS status
)
SELECT object, status FROM (
  SELECT 0 AS position, 'migration 072' AS object, status FROM answer
  UNION ALL SELECT 1, object, CASE WHEN there THEN 'ok' ELSE 'missing' END FROM needed
  UNION ALL SELECT 2, object, CASE WHEN NOT there THEN 'not there' WHEN closed THEN 'ok' ELSE 'too open or too closed' END FROM parts
  UNION ALL SELECT 3, c.object,
    CASE WHEN to_regclass('public.' || c.name) IS NULL THEN 'not there'
         ELSE (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.name), false, true, '')))[1]::text END
  FROM counts c
) r ORDER BY position, object;
