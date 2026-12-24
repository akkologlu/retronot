-- ============================================================================
-- 992_card_ownership_preflight.sql
--
-- Read-only look at a database before and after migration 069. One SELECT; works
-- with and without it, and also where tables or functions are missing. It
-- returns counts, names of database objects and up to 20 ids per finding, never
-- contents, names of people or addresses. See docs/database-readiness.md,
-- section 13.
--
-- Q-00 is the answer:
--   GO         : 069 can run now
--   WAIT       : nothing is wrong, but somebody is saving; run this again
--   LOOK       : 069 would work, but this was not expected; a person decides
--   STOP       : do not run 069
--   IN PLACE   : 069 is already there, completely
--
-- status of the other rows
--   ok, missing (not there), partial (some of it is there), unexpected (there,
--   but not as the migrations create it), wait, unknown (could not be counted)
-- ============================================================================
WITH
-- What 069 builds on -------------------------------------------------------
need_columns (tbl, col, typ) AS (
  VALUES
    ('retro_cards', 'id', 'uuid'), ('retro_cards', 'retro_id', 'uuid'), ('retro_cards', 'author_id', 'uuid'),
    ('retro_cards', 'participant_id', 'uuid'), ('retro_cards', 'content', 'text'), ('retro_cards', 'column_name', 'text'),
    ('retro_cards', 'group_id', 'uuid'), ('retro_cards', 'author_revealed', 'boolean'),
    ('retro_cards', 'created_at', 'timestamp with time zone'),
    ('retro_groups', 'id', 'uuid'), ('retro_groups', 'retro_id', 'uuid'),
    ('retro_participants', 'id', 'uuid'), ('retro_participants', 'retro_id', 'uuid'), ('retro_participants', 'user_id', 'uuid'),
    ('retros', 'id', 'uuid'), ('retros', 'team_id', 'uuid'), ('retros', 'phase', 'text'),
    ('retros', 'archived_at', 'timestamp with time zone'), ('retros', 'phase_started_at', 'timestamp with time zone'),
    ('team_members', 'team_id', 'uuid'), ('team_members', 'user_id', 'uuid')
),
need_tables AS (
  SELECT DISTINCT n.tbl, to_regclass('public.' || n.tbl) AS oid FROM need_columns n
),
-- role: "before" is needed by 069, "part" belongs to 069.
-- Fingerprints: of 051 (old), and of 069 (new). NULL: not there. Two old ones: the
-- same code with and without the comment line of 051; production has it without.
functions (role, name, args, result, definer, old_body, new_body) AS (
  VALUES
    ('before', 'prevent_card_content_overwrite', '', 'trigger', false, '7e48edce3edcd845be57e38dfa47d2c0', NULL),
    ('before', 'prevent_unrevealing_card', '', 'trigger', false, '081478e13839e9c05a69b2321fba9f3f', NULL),
    ('before', 'dissolve_group_if_empty', 'uuid', 'void', true, '3bee50b8606b07a4d500bbe0c1df6afd 785acee21bcc11276273b76c51ec8bd8', NULL),
    ('part', 'protect_card_owner', '', 'trigger', false, NULL, 'a87cc53204dc6b302dcf5c6a111f471a'),
    ('part', 'board_cards', 'uuid', 'record', true, NULL, 'bd3c024d016119f0b45dc7febdf03dbd')
),
-- type: bit mask of pg_trigger.tgtype (1 ROW, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE)
triggers (role, tbl, name, fn, type, update_of) AS (
  VALUES
    ('before', 'retro_cards', 'no_content_overwrite', 'prevent_card_content_overwrite', 19, NULL::text),
    ('before', 'retro_cards', 'no_unreveal', 'prevent_unrevealing_card', 19, NULL),
    ('part', 'retro_cards', 'protect_card_owner', 'protect_card_owner', 23, NULL)
),
-- Every rule for cards that the migrations leave behind (r, a, w, d: read, add, change, delete)
rules (name, cmd) AS (
  VALUES
    ('Participants can view cards', 'r'), ('Team members can view cards', 'r'), ('Participants can create cards', 'a'),
    ('Participants can update any card', 'w'), ('Author can reveal card', 'w'), ('Authors can delete own cards', 'd')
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
      WHEN b.body = ANY (string_to_array(f.old_body, ' ')) THEN 'old'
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
-- The three parts of 069: as before it, as after it, or neither.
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
    ELSE 'partial' END AS of_069
  FROM parts
),
-- Rows are counted only where all tables and columns are there --------------
counts (check_id, severity, finding, query) AS (
  VALUES
    ('Q-10', 'look', 'cards in a group of another retro (they stay as they are)',
     $q$SELECT c.id FROM public.retro_cards c JOIN public.retro_groups g ON g.id = c.group_id
        WHERE g.retro_id IS DISTINCT FROM c.retro_id$q$),
    ('Q-11', 'look', 'cards that name an entry of another retro or another person (they stay as they are)',
     $q$SELECT c.id FROM public.retro_cards c JOIN public.retro_participants p ON p.id = c.participant_id
        WHERE p.retro_id IS DISTINCT FROM c.retro_id OR (p.user_id IS NOT NULL AND p.user_id IS DISTINCT FROM c.author_id)$q$),
    ('Q-12', 'info', 'cards without an author (nobody can edit or reveal them; they can still be grouped)',
     $q$SELECT c.id FROM public.retro_cards c WHERE c.author_id IS NULL$q$),
    ('Q-13', 'info', 'cards whose author has no entry in the retro (usually somebody who left the team)',
     $q$SELECT c.id FROM public.retro_cards c WHERE c.author_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM public.retro_participants p WHERE p.retro_id = c.retro_id AND p.user_id = c.author_id)$q$),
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
  SELECT 'Q-01', 'blocks', 'PostgreSQL 14 or newer',
    CASE WHEN current_setting('server_version_num')::int >= 140000 THEN 'ok' ELSE 'unexpected' END, NULL::bigint, NULL::text[]
  UNION ALL
  SELECT 'Q-02', 'blocks', 'the tables and columns that 069 uses',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'missing') THEN 'missing' ELSE 'unexpected' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM table_states
  UNION ALL
  SELECT 'Q-03', 'blocks', 'the functions of 051 that stay as they are',
    CASE WHEN bool_and(status = 'old') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'old'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'old')
  FROM function_states WHERE role = 'before'
  UNION ALL
  SELECT 'Q-04', 'blocks', 'the triggers of 051: there, switched on, with their own function',
    CASE WHEN bool_and(status = 'ok') THEN 'ok' WHEN bool_or(status = 'unexpected') THEN 'unexpected'
         WHEN bool_or(status = 'switched off') THEN 'switched off' ELSE 'missing' END,
    count(*) FILTER (WHERE status <> 'ok'), array_agg(object || ': ' || status ORDER BY object) FILTER (WHERE status <> 'ok')
  FROM trigger_states WHERE role = 'before'
  UNION ALL
  -- "not there" and "complete" are both fine. Otherwise every part is listed.
  SELECT 'Q-05', 'blocks', '069 itself: not there, or complete', s.of_069,
    (SELECT count(*) FROM parts p WHERE p.side = 'after'),
    CASE WHEN s.of_069 NOT IN ('not there', 'complete') THEN (SELECT array_agg(p.object || ': ' || p.found ORDER BY p.object) FROM parts p) END
  FROM state s
  UNION ALL
  SELECT 'Q-06', 'blocks', 'the current role may change these tables and functions',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(o.object ORDER BY o.object)
  FROM (
    SELECT 'table ' || c.relname AS object, c.relowner AS owner FROM pg_class c
    WHERE c.oid = to_regclass('public.retro_cards')
    UNION ALL
    SELECT 'function ' || f.name, p.proowner FROM functions f
    JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.name || '(' || f.args || ')') WHERE f.role = 'part'
  ) o WHERE NOT pg_has_role(o.owner, 'USAGE')
  UNION ALL
  SELECT 'Q-07', 'look', 'triggers on retro_cards that no migration creates',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*), array_agg(t.tgname::text ORDER BY t.tgname)
  FROM pg_trigger t
  WHERE NOT t.tgisinternal AND t.tgrelid = to_regclass('public.retro_cards')
    AND NOT EXISTS (SELECT 1 FROM triggers g WHERE g.name = t.tgname)
    -- 017, only in databases built from 001-028
    AND t.tgname <> 'on_group_dissolution'
  UNION ALL
  SELECT 'Q-08', 'blocks', 'the rules for cards: those of the migrations and no others',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, count(*),
    array_agg(coalesce(p.polname::text || CASE WHEN r.name IS NULL THEN ': unknown' ELSE ': changed' END, r.name || ': missing') ORDER BY coalesce(p.polname::text, r.name))
  FROM rules r
  FULL JOIN (SELECT * FROM pg_policy WHERE polrelid = to_regclass('public.retro_cards')) p ON p.polname = r.name
  WHERE r.name IS NULL OR p.polname IS NULL OR p.polcmd::text <> r.cmd OR NOT p.polpermissive
    OR (r.cmd = 'd' AND pg_get_expr(p.polqual, p.polrelid) <> '(author_id = auth.uid())')
  UNION ALL
  SELECT 'Q-09', 'wait', 'open transactions that hold a lock on retro_cards for more than 5 seconds',
    CASE WHEN count(*) = 0 THEN 'ok' ELSE 'wait' END, count(DISTINCT l.pid), NULL
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE l.relation = to_regclass('public.retro_cards')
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
SELECT 'Q-00' AS check_id, 'answer' AS severity, 'can 069 run now' AS finding, a.status, NULL::bigint AS rows, a.why AS details FROM answer a
UNION ALL
SELECT f.check_id, f.severity, f.finding, f.status, f.rows, f.details FROM findings f
ORDER BY check_id;
