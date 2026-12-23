-- ============================================================================
-- 993_phase_rules_preflight.sql
--
-- Read-only look at a database before and after migration 068. One SELECT; works
-- with and without it, and also where tables or functions are missing. It
-- returns counts, names of database objects and up to 20 ids per finding, never
-- contents, names of people or addresses. See docs/database-readiness.md,
-- section 12.
--
-- Q-00 is the answer:
--   GO         : 068 can run now
--   WAIT       : nothing is wrong, but somebody is voting or saving; run this again
--   LOOK       : 068 would work, but this was not expected; a person decides
--   STOP       : do not run 068
--   IN PLACE   : 068 is already there, completely
--
-- status of the other rows
--   ok, missing (not there), partial (some of it is there), unexpected (there,
--   but not as the migrations create it), wait, unknown (could not be counted)
-- ============================================================================
WITH
-- What 068 builds on -------------------------------------------------------
need_columns (tbl, col, typ) AS (
  VALUES
    ('retros', 'id', 'uuid'), ('retros', 'phase', 'text'), ('retros', 'config', 'jsonb'),
    ('retros', 'created_by', 'uuid'), ('retros', 'moderator_id', 'uuid'),
    ('retros', 'archived_at', 'timestamp with time zone'), ('retros', 'phase_started_at', 'timestamp with time zone'),
    ('retro_votes', 'id', 'uuid'), ('retro_votes', 'retro_id', 'uuid'),
    ('retro_votes', 'card_id', 'uuid'), ('retro_votes', 'participant_id', 'uuid'),
    ('retro_participants', 'id', 'uuid'), ('retro_participants', 'retro_id', 'uuid'), ('retro_participants', 'user_id', 'uuid'),
    ('retro_cards', 'id', 'uuid'), ('retro_cards', 'retro_id', 'uuid'),
    ('retro_presence', 'retro_id', 'uuid'), ('retro_presence', 'user_id', 'uuid'),
    ('retro_presence', 'last_seen_at', 'timestamp with time zone')
),
need_tables AS (
  SELECT DISTINCT n.tbl, to_regclass('public.' || n.tbl) AS oid FROM need_columns n
),
-- role: "before" is needed by 068, "part" belongs to 068.
-- Fingerprints: of 058 / 062 / 051 (old), and of 068 (new). NULL: not there.
functions (role, name, args, result, definer, old_body, new_body) AS (
  VALUES
    ('before', 'guard_moderator_id', '', 'trigger', false, '190e6d87f4c2b05a1363b3a416dbfe7e', NULL),
    ('before', 'guard_action_review', '', 'trigger', false, '733b55c47c38ce4382e6ca14748c1849', NULL),
    ('before', 'check_vote_limit', '', 'trigger', true, '5687e3131c360080808ffe81825c0d92', NULL),
    ('part', 'claim_moderator', 'uuid', 'void', true, '1ddcd365ab550edc67bfa9d12e00043f', '1c54459e695cdc7fd44f9df72adf5df1'),
    ('part', 'transfer_moderator', 'uuid, uuid', 'void', true, '46c430d17adbda27d642f538aae3ac14', '3d2f2fd2f83a0274215ec45d7240f5c0'),
    ('part', 'guard_retro_changes', '', 'trigger', false, NULL, '405bbddc773e0acf5dbde90dc1a230d5'),
    ('part', 'guard_votes', '', 'trigger', false, NULL, '632dea818d1b870a6445947e181ff814'),
    ('part', 'voting_is_open', 'uuid, uuid, uuid', 'boolean', true, NULL, '96269dcb18bb478508ee21425446cb50')
),
-- type: bit mask of pg_trigger.tgtype (1 ROW, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE)
triggers (role, tbl, name, fn, type, update_of) AS (
  VALUES
    ('before', 'retros', 'guard_moderator_id', 'guard_moderator_id', 19, 'moderator_id'),
    ('before', 'retros', 'guard_action_review', 'guard_action_review', 23, NULL),
    ('before', 'retro_votes', 'enforce_vote_limit', 'check_vote_limit', 7, NULL),
    ('part', 'retros', 'guard_retro_changes', 'guard_retro_changes', 19, NULL),
    ('part', 'retro_votes', 'a_guard_votes', 'guard_votes', 15, NULL)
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
      WHEN b.body = f.old_body THEN 'old'
      WHEN b.body = f.new_body THEN 'new'
      ELSE 'unexpected' END AS status
  FROM functions f
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.name || '(' || f.args || ')')
  -- Spaces and line ends do not count: they depend on where the file was pasted.
  LEFT JOIN LATERAL (SELECT md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) AS body) b ON true
),
trigger_states AS (
  SELECT g.role, 'trigger ' || g.name || ' on ' || g.tbl AS object,
    CASE WHEN t.oid IS NULL THEN 'missing'
         WHEN t.tgenabled = 'D' THEN 'switched off'
         WHEN t.tgenabled NOT IN ('O', 'A') THEN 'unexpected'
         WHEN t.tgfoid IS DISTINCT FROM to_regprocedure('public.' || g.fn || '()') OR t.tgtype <> g.type OR t.tgqual IS NOT NULL
           OR (SELECT string_agg(a.attname, ',') FROM pg_attribute a WHERE a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[]))
              IS DISTINCT FROM g.update_of THEN 'unexpected'
         ELSE 'ok' END AS status
  FROM triggers g
  LEFT JOIN pg_trigger t ON t.tgrelid = to_regclass('public.' || g.tbl) AND t.tgname = g.name AND NOT t.tgisinternal
),
-- The seven parts of 068: as before it, as after it, or neither.
parts AS (
  SELECT f.object, f.status AS found,
    CASE WHEN f.status = 'new' THEN 'after' WHEN f.status = 'old' THEN 'before'
         WHEN f.status = 'missing' AND e.old_body IS NULL THEN 'before'
         WHEN f.status = 'missing' THEN 'missing'
         ELSE 'unexpected' END AS side
  FROM function_states f JOIN functions e ON f.object = 'function ' || e.name || '(' || e.args || ')'
  WHERE f.role = 'part'
  UNION ALL
  SELECT t.object, t.status, CASE t.status WHEN 'ok' THEN 'after' WHEN 'missing' THEN 'before' ELSE 'unexpected' END
  FROM trigger_states t WHERE t.role = 'part'
),
state AS (
  SELECT CASE
    WHEN bool_or(side = 'unexpected') THEN 'unexpected'
    WHEN bool_or(side = 'missing') THEN 'missing'
    WHEN bool_and(side = 'before') THEN 'not there'
    WHEN bool_and(side = 'after') THEN 'complete'
    ELSE 'partial' END AS of_068
  FROM parts
),
-- Rows are counted only where all tables and columns are there --------------
counts (check_id, severity, finding, query) AS (
  VALUES
    ('Q-10', 'wait', 'retros that are voting right now (moved in the last 12 hours, or somebody is there)',
     $q$SELECT r.id FROM public.retros r WHERE r.phase = 'vote' AND r.archived_at IS NULL
        AND (r.phase_started_at > now() - interval '12 hours'
             OR EXISTS (SELECT 1 FROM public.retro_presence p WHERE p.retro_id = r.id AND p.last_seen_at > now() - interval '2 minutes'))$q$),
    ('Q-11', 'look', 'retros in a phase the application does not know',
     $q$SELECT r.id FROM public.retros r
        WHERE r.phase IS NULL OR r.phase NOT IN ('lobby', 'review', 'write', 'group', 'vote', 'discuss', 'summary')$q$),
    ('Q-12', 'look', 'votes whose card or participant belongs to another retro (they stay as they are)',
     $q$SELECT v.id FROM public.retro_votes v
        LEFT JOIN public.retro_cards c ON c.id = v.card_id
        LEFT JOIN public.retro_participants p ON p.id = v.participant_id
        WHERE c.retro_id IS DISTINCT FROM v.retro_id OR p.retro_id IS DISTINCT FROM v.retro_id$q$),
    ('Q-13', 'info', 'participants with more votes than their retro allows today (they stay as they are)',
     $q$SELECT v.participant_id AS id FROM public.retro_votes v JOIN public.retros r ON r.id = v.retro_id
        GROUP BY v.participant_id, r.id
        HAVING count(*) > greatest(coalesce(substring(r.config ->> 'voteLimit' FROM '^\d{1,6}$')::int, 5), 1)$q$),
    ('Q-14', 'info', 'retros under way: neither finished nor archived, and moved within the last 12 hours',
     $q$SELECT r.id FROM public.retros r WHERE r.phase NOT IN ('lobby', 'summary') AND r.archived_at IS NULL
        AND r.phase_started_at > now() - interval '12 hours'$q$),
    ('Q-15', 'info', 'unfinished retros without a moderator and a creator (a participant can take over)',
     $q$SELECT r.id FROM public.retros r WHERE r.moderator_id IS NULL AND r.created_by IS NULL
        AND r.phase <> 'summary' AND r.archived_at IS NULL$q$)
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
  SELECT 'Q-01', 'blocks', 'PostgreSQL 14 or newer',
    CASE WHEN current_setting('server_version_num')::int >= 140000 THEN 'ok' ELSE 'unexpected' END, NULL::bigint, NULL::text[]
  UNION ALL
  SELECT 'Q-02', 'blocks', 'the tables and columns that 068 uses',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'missing') THEN 'missing' ELSE 'unexpected' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM table_states
  UNION ALL
  SELECT 'Q-03', 'blocks', 'the functions of 051, 058 and 062 that stay as they are',
    CASE WHEN bool_and(status = 'old') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'old'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'old')
  FROM function_states WHERE role = 'before'
  UNION ALL
  SELECT 'Q-04', 'blocks', 'the triggers of 034, 058 and 062: there, switched on, with their own function',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected'
         WHEN bool_or(status = 'switched off') THEN 'switched off' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM trigger_states WHERE role = 'before'
  UNION ALL
  -- "not there" and "complete" are both fine. Otherwise every part is listed.
  SELECT 'Q-05', 'blocks', '068 itself: not there, or complete', s.of_068,
    (SELECT count(*) FROM parts p WHERE p.side = 'after'),
    CASE WHEN s.of_068 NOT IN ('not there', 'complete') THEN (SELECT array_agg(p.object || ': ' || p.found ORDER BY p.object) FROM parts p) END
  FROM state s
  UNION ALL
  SELECT 'Q-06', 'blocks', 'the current role may change these tables and functions',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(o.object ORDER BY o.object)
  FROM (
    SELECT 'table ' || c.relname AS object, c.relowner AS owner FROM pg_class c
    WHERE c.oid IN (to_regclass('public.retros'), to_regclass('public.retro_votes'), to_regclass('public.retro_participants'))
    UNION ALL
    SELECT 'function ' || f.name, p.proowner FROM functions f
    JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.name || '(' || f.args || ')') WHERE f.role = 'part'
  ) o WHERE NOT pg_has_role(o.owner, 'USAGE')
  UNION ALL
  SELECT 'Q-07', 'look', 'triggers on retros and retro_votes that no migration creates',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(t.tgname::text ORDER BY t.tgname)
  FROM pg_trigger t
  WHERE NOT t.tgisinternal AND t.tgrelid IN (to_regclass('public.retros'), to_regclass('public.retro_votes'))
    AND NOT EXISTS (SELECT 1 FROM triggers g WHERE g.name = t.tgname AND to_regclass('public.' || g.tbl) = t.tgrelid)
  UNION ALL
  SELECT 'Q-08', 'look', 'rules that let clients edit a vote (068 guards adding and removing)',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(p.polname::text ORDER BY p.polname)
  FROM pg_policy p
  WHERE p.polrelid = to_regclass('public.retro_votes') AND p.polpermissive AND p.polcmd IN ('w', '*')
  UNION ALL
  SELECT 'Q-09', 'wait', 'open transactions that hold a lock on retros or retro_votes for more than 5 seconds',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'wait' END, count(DISTINCT l.pid), NULL
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE l.relation IN (to_regclass('public.retros'), to_regclass('public.retro_votes'))
    AND l.pid <> pg_backend_pid() AND a.xact_start < now() - interval '5 seconds'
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
SELECT 'Q-00' AS check_id, 'answer' AS severity, 'can 068 run now' AS finding, a.status, NULL::bigint AS rows, a.why AS details FROM answer a
UNION ALL
SELECT f.check_id, f.severity, f.finding, f.status, f.rows, f.details FROM findings f
ORDER BY check_id;
