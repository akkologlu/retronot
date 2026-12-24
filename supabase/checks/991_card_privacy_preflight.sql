-- ============================================================================
-- 991_card_privacy_preflight.sql
--
-- Read-only look at a database before and after migration 070. One SELECT; works
-- with and without it, and also where tables or functions are missing. It
-- returns counts, names of database objects and up to 20 ids per finding, never
-- contents, names of people or addresses. See docs/database-readiness.md,
-- section 14.
--
-- It cannot see which application is live: the one that reads through
-- board_cards() has to be, before 070 runs.
--
-- Q-00 is the answer:
--   GO         : 070 can run now
--   WAIT       : nothing is wrong, but somebody is saving; run this again
--   LOOK       : 070 would work, but this was not expected; a person decides
--   STOP       : do not run 070
--   IN PLACE   : 070 is already there, completely
--
-- status of the other rows
--   ok, missing (not there), partial (some of it is there), unexpected (there,
--   but not as the migrations create it), wait, unknown (could not be counted)
-- ============================================================================
WITH
-- What 070 builds on -------------------------------------------------------
need_columns (tbl, col, typ) AS (
  VALUES
    ('retro_cards', 'id', 'uuid'), ('retro_cards', 'retro_id', 'uuid'), ('retro_cards', 'author_id', 'uuid'),
    ('retro_cards', 'participant_id', 'uuid'), ('retro_cards', 'content', 'text'), ('retro_cards', 'column_name', 'text'),
    ('retro_cards', 'group_id', 'uuid'), ('retro_cards', 'author_revealed', 'boolean'),
    ('retro_cards', 'created_at', 'timestamp with time zone'),
    ('retro_participants', 'retro_id', 'uuid'), ('retro_participants', 'user_id', 'uuid'),
    ('retros', 'id', 'uuid'), ('retros', 'team_id', 'uuid'), ('retros', 'phase', 'text'),
    ('retros', 'archived_at', 'timestamp with time zone'), ('retros', 'phase_started_at', 'timestamp with time zone'),
    ('team_members', 'team_id', 'uuid'), ('team_members', 'user_id', 'uuid')
),
need_tables AS (
  SELECT DISTINCT tbl, to_regclass('public.' || tbl) AS oid FROM need_columns
),
-- before: has to be there as 064 and 069 left it. part: comes with 070.
functions (role, name, args, result, definer, body) AS (
  VALUES
    ('before', 'my_retro_ids', '', 'uuid', true, '9bf1e2be7a8beb2584c728d87afd9a27'),
    ('before', 'my_team_retro_ids', '', 'uuid', true, 'f49aa2970d1834b95b78f7187e1b7fbf'),
    ('before', 'protect_card_owner', '', 'trigger', false, 'a87cc53204dc6b302dcf5c6a111f471a'),
    ('before', 'board_cards', 'uuid', 'record', true, 'bd3c024d016119f0b45dc7febdf03dbd'),
    ('part', 'my_open_retro_ids', '', 'uuid', true, 'ca7d26ac2376c06b9897f41d681f0f2b')
),
-- type: bit mask of pg_trigger.tgtype (1 ROW, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE)
triggers (tbl, name, fn, type) AS (
  VALUES
    ('retro_cards', 'no_content_overwrite', 'prevent_card_content_overwrite', 19),
    ('retro_cards', 'no_unreveal', 'prevent_unrevealing_card', 19),
    ('retro_cards', 'protect_card_owner', 'protect_card_owner', 23)
),
-- Every rule for cards that the migrations leave behind (r, a, w, d: read, add,
-- change, delete). For the two that 070 changes: what they say before and after.
rules (name, cmd, before, after) AS (
  VALUES
    ('Participants can view cards', 'r', '(retro_id IN ( SELECT my_retro_ids() AS my_retro_ids))',
       '((author_id = ( SELECT auth.uid() AS uid)) AND (retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)))'),
    ('Team members can view cards', 'r', '(retro_id IN ( SELECT my_team_retro_ids() AS my_team_retro_ids))',
       '(retro_id IN ( SELECT my_open_retro_ids() AS my_open_retro_ids))'),
    ('Participants can create cards', 'a', NULL, NULL), ('Participants can update any card', 'w', NULL, NULL),
    ('Author can reveal card', 'w', NULL, NULL), ('Authors can delete own cards', 'd', NULL, NULL)
),
-- The columns clients keep after 070.
kept (privilege, cols) AS (
  VALUES
    ('SELECT', 'author_revealed,column_name,created_at,group_id,id,retro_id'),
    ('UPDATE', 'author_revealed,column_name,content,group_id')
),
client_roles (name, oid) AS (
  SELECT rolname::text, oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
),
-- What is there --------------------------------------------------------------
table_states AS (
  SELECT 'table ' || t.tbl AS object,
    CASE WHEN t.oid IS NULL THEN 'missing'
         WHEN c.relkind <> 'r' OR NOT c.relrowsecurity OR c.relforcerowsecurity THEN 'unexpected'
         ELSE 'ok' END AS status
  FROM need_tables t LEFT JOIN pg_class c ON c.oid = t.oid
  UNION ALL
  SELECT 'column ' || n.tbl || '.' || n.col,
    CASE WHEN a.attname IS NULL THEN 'missing'
         WHEN format_type(a.atttypid, NULL) <> n.typ THEN 'unexpected'
         ELSE 'ok' END
  FROM need_columns n
  JOIN need_tables t ON t.tbl = n.tbl AND t.oid IS NOT NULL
  LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = n.col AND NOT a.attisdropped
),
function_states AS (
  SELECT f.role, 'function ' || f.name || '(' || f.args || ')' AS object,
    CASE
      -- The same name with other arguments is somebody else's function.
      WHEN EXISTS (SELECT 1 FROM pg_proc o WHERE o.pronamespace = to_regnamespace('public') AND o.proname = f.name
                   AND o.oid IS DISTINCT FROM p.oid) THEN 'unexpected'
      WHEN p.oid IS NULL THEN 'missing'
      WHEN p.prosecdef <> f.definer OR format_type(p.prorettype, NULL) <> f.result THEN 'unexpected'
      -- Spaces and line ends do not count: they depend on where the file was pasted.
      WHEN md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = f.body THEN 'ok'
      ELSE 'unexpected' END AS status
  FROM functions f
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.name || '(' || f.args || ')')
),
trigger_states AS (
  SELECT 'trigger ' || g.name || ' on ' || g.tbl AS object,
    CASE WHEN t.oid IS NULL THEN 'missing'
         WHEN t.tgenabled = 'D' THEN 'switched off'
         WHEN t.tgenabled NOT IN ('O', 'A') THEN 'unexpected'
         WHEN t.tgfoid IS DISTINCT FROM to_regprocedure('public.' || g.fn || '()') OR t.tgtype <> g.type OR t.tgqual IS NOT NULL
           OR t.tgattr::text <> '' THEN 'unexpected'
         ELSE 'ok' END AS status
  FROM triggers g
  LEFT JOIN pg_trigger t ON t.tgrelid = to_regclass('public.' || g.tbl) AND t.tgname = g.name AND NOT t.tgisinternal
),
card_rules AS (
  -- Depending on the search path the names come with or without their schema.
  SELECT p.*, replace(pg_get_expr(p.polqual, p.polrelid), 'public.', '') AS says
  FROM pg_policy p WHERE p.polrelid = to_regclass('public.retro_cards')
),
-- The parts of 070: as before it, as after it, or neither.
parts AS (
  SELECT f.object, f.status AS found,
    CASE f.status WHEN 'ok' THEN 'after' WHEN 'missing' THEN 'before' ELSE 'unexpected' END AS side
  FROM function_states f WHERE f.role = 'part'
  UNION ALL
  SELECT 'rule ' || r.name, coalesce(p.says, 'missing'),
    CASE p.says WHEN r.before THEN 'before' WHEN r.after THEN 'after' ELSE 'unexpected' END
  FROM rules r LEFT JOIN card_rules p ON p.polname = r.name
  WHERE r.before IS NOT NULL
  UNION ALL
  SELECT k.privilege || ' of ' || c.name, x.cols,
    CASE WHEN has_table_privilege(c.oid, t.oid, k.privilege) THEN 'before' WHEN x.cols = k.cols THEN 'after' ELSE 'unexpected' END
  FROM kept k CROSS JOIN client_roles c
  JOIN need_tables t ON t.tbl = 'retro_cards' AND t.oid IS NOT NULL
  CROSS JOIN LATERAL (
    SELECT coalesce(string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C"), 'none') AS cols FROM pg_attribute a
    WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(c.oid, t.oid, a.attnum, k.privilege)) x
),
state AS (
  SELECT CASE
    WHEN count(*) <> 7 OR bool_or(side = 'unexpected') THEN 'unexpected'
    WHEN bool_and(side = 'before') THEN 'not there'
    WHEN bool_and(side = 'after') THEN 'complete'
    ELSE 'partial' END AS of_070
  FROM parts
),
-- Rows are counted only where all tables and columns are there --------------
counts (check_id, severity, finding, query) AS (
  VALUES
    ('Q-12', 'info', 'cards without an author (nobody reads their text while people write)',
     $q$SELECT c.id FROM public.retro_cards c WHERE c.author_id IS NULL$q$),
    ('Q-13', 'info', 'retros in which people write at the moment, moved within the last 12 hours',
     $q$SELECT r.id FROM public.retros r WHERE r.phase = 'write' AND r.archived_at IS NULL
        AND r.phase_started_at > now() - interval '12 hours'$q$),
    ('Q-14', 'info', 'retros under way: neither finished nor archived, and moved within the last 12 hours',
     $q$SELECT r.id FROM public.retros r WHERE r.phase NOT IN ('lobby', 'summary') AND r.archived_at IS NULL
        AND r.phase_started_at > now() - interval '12 hours'$q$)
),
counted AS (
  SELECT c.check_id, c.severity, c.finding, (xpath('/row/n/text()', x.r))[1]::text::bigint AS n,
    string_to_array((xpath('/row/ids/text()', x.r))[1]::text, ' ') AS ids
  FROM counts c
  CROSS JOIN LATERAL (SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM table_states t WHERE t.status = 'missing')
    THEN query_to_xml('SELECT count(*) AS n, string_agg(id::text, '' '' ORDER BY id) FILTER (WHERE i <= 20) AS ids
                       FROM (SELECT id, row_number() OVER (ORDER BY id) AS i FROM (' || c.query || ') s) s', false, true, '') END AS r) x
),
findings (check_id, severity, finding, status, rows, details) AS (
  SELECT 'Q-01', 'blocks', 'PostgreSQL 14 or newer, and the roles of the API',
    CASE WHEN current_setting('server_version_num')::int >= 140000 AND (SELECT count(*) FROM client_roles) = 2 THEN 'ok' ELSE 'unexpected' END,
    NULL::bigint, NULL::text[]
  UNION ALL
  SELECT 'Q-02', 'blocks', 'the tables and columns that 070 uses',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'missing') THEN 'missing' ELSE 'unexpected' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM table_states
  UNION ALL
  SELECT 'Q-03', 'blocks', 'the functions of 064 and 069 that stay as they are',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM function_states WHERE role = 'before'
  UNION ALL
  SELECT 'Q-04', 'blocks', 'the triggers of 051 and 069: there, switched on, with their own function',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected'
         WHEN bool_or(status = 'switched off') THEN 'switched off' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM trigger_states
  UNION ALL
  -- "not there" and "complete" are both fine. Otherwise every part is listed.
  SELECT 'Q-05', 'blocks', '070 itself: not there, or complete', s.of_070,
    (SELECT count(*) FROM parts p WHERE p.side = 'after'),
    CASE WHEN s.of_070 NOT IN ('not there', 'complete')
         THEN (SELECT array_agg(p.object || ': ' || p.side || ' (' || p.found || ')' ORDER BY p.object) FROM parts p) END
  FROM state s
  UNION ALL
  SELECT 'Q-06', 'blocks', 'the current role may change the table and the function',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(o.object ORDER BY o.object)
  FROM (
    SELECT 'table ' || c.relname AS object, c.relowner AS owner FROM pg_class c
    WHERE c.oid = to_regclass('public.retro_cards')
    UNION ALL
    SELECT 'function ' || f.name, p.proowner FROM functions f
    JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.name || '(' || f.args || ')') WHERE f.role = 'part'
  ) o WHERE NOT pg_has_role(o.owner, 'USAGE')
  UNION ALL
  -- Rules add up: one more for reading would leave the cards open.
  SELECT 'Q-07', 'blocks', 'the rules for cards: those of the migrations and no others',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*),
    array_agg(coalesce(p.polname::text || CASE WHEN r.name IS NULL THEN ': unknown' ELSE ': changed' END, r.name || ': missing') ORDER BY coalesce(p.polname::text, r.name))
  FROM rules r
  FULL JOIN card_rules p ON p.polname = r.name
  WHERE r.name IS NULL OR p.polname IS NULL OR p.polcmd::text <> r.cmd OR NOT p.polpermissive
    OR (r.cmd = 'd' AND p.says <> '(author_id = auth.uid())')
  UNION ALL
  -- Other ways to the cards, which 070 does not close.
  SELECT 'Q-08', 'look', 'views, and functions with the rights of their owner, that use retro_cards and come from no migration',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(o.object ORDER BY o.object)
  FROM (
    SELECT DISTINCT 'view ' || v.oid::regclass AS object FROM pg_class v
    JOIN pg_rewrite w ON w.ev_class = v.oid JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = w.oid
    WHERE v.relkind IN ('v', 'm') AND d.refclassid = 'pg_class'::regclass AND d.refobjid = to_regclass('public.retro_cards')
    UNION ALL
    SELECT 'function ' || p.oid::regprocedure FROM pg_proc p
    WHERE p.prosecdef AND p.prosrc ILIKE '%retro_cards%' AND p.pronamespace = to_regnamespace('public')
      AND p.proname NOT IN ('board_cards', 'dissolve_group_if_empty', 'handle_group_dissolution', 'voting_is_open')
  ) o
  UNION ALL
  SELECT 'Q-09', 'wait', 'open transactions that hold a lock on retro_cards for more than 5 seconds',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'wait' END, count(DISTINCT l.pid), NULL
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE l.relation = to_regclass('public.retro_cards')
    AND l.pid <> pg_backend_pid() AND a.xact_start < now() - interval '5 seconds'
  UNION ALL
  -- The change feed follows the rules and rights of the table; it needs all of it.
  SELECT 'Q-10', 'look', 'the change feed delivers retro_cards, whole',
    CASE WHEN count(*) FILTER (WHERE to_jsonb(r)->>'prqual' IS NULL AND to_jsonb(r)->>'prattrs' IS NULL) = 1 THEN 'ok' ELSE 'unexpected' END, count(*), NULL
  FROM pg_publication_rel r JOIN pg_publication p ON p.oid = r.prpubid AND p.pubname = 'supabase_realtime'
  WHERE r.prrelid = to_regclass('public.retro_cards')
  UNION ALL
  -- A right through another role would survive taking it from these two.
  SELECT 'Q-11', 'look', 'the roles of the API belong to no other role',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(c.name || ' in ' || g.rolname ORDER BY 1)
  FROM pg_auth_members m JOIN client_roles c ON c.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
  UNION ALL
  SELECT c.check_id, c.severity, c.finding,
    CASE WHEN c.n IS NULL THEN 'unknown' WHEN c.n = 0 OR c.severity = 'info' THEN 'ok' WHEN c.severity = 'wait' THEN 'wait' ELSE 'unexpected' END,
    c.n, c.ids
  FROM counted c
),
answer AS (
  SELECT CASE
    WHEN bool_or(severity = 'blocks' AND status NOT IN ('ok', 'not there', 'complete')) THEN 'STOP'
    WHEN bool_or(check_id = 'Q-05' AND status = 'complete') THEN 'IN PLACE'
    WHEN bool_or(severity = 'look' AND status <> 'ok') THEN 'LOOK'
    WHEN bool_or(severity = 'wait' AND status <> 'ok') THEN 'WAIT'
    ELSE 'GO' END AS status,
    array_agg(check_id || ' ' || status ORDER BY check_id) FILTER (WHERE severity <> 'info' AND status NOT IN ('ok', 'not there', 'complete')) AS why
  FROM findings
)
SELECT 'Q-00' AS check_id, 'answer' AS severity, 'can 070 run now' AS finding, a.status, NULL::bigint AS rows, a.why AS details FROM answer a
UNION ALL
SELECT f.check_id, f.severity, f.finding, f.status, f.rows, f.details FROM findings f
ORDER BY check_id;
