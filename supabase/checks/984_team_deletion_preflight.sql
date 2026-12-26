-- ============================================================================
-- 984_team_deletion_preflight.sql
--
-- Read-only look at a database before and after migration 081. One SELECT. It
-- returns names of database objects and numbers: no names of people or teams, no
-- texts, no addresses, no ids. See docs/database-readiness.md, section 19.
--
-- Q-00 is the answer:
--   GO         : 081 can run now, or again after rollback_081
--   WAIT       : nothing is wrong, but somebody is saving; run this again
--   STOP       : something is not as the migrations create it, or this role cannot
--                apply 081; details name it; do not run 081
--   IN PLACE   : 081 is there, completely
-- The numbers N-01 to N-12 have to be the same before and after 081 and after undoing
-- it, as long as nobody works in between.
-- ============================================================================
WITH
tables (tbl) AS (VALUES ('teams'), ('retros')),
-- Everything that decides what happens to a team and its retros. Spaces, line ends and
-- "public." do not count: they depend on how a file was run.
facts (object, state) AS (
  SELECT 'rule ' || t.tbl || ': ' || p.polname, md5(concat_ws('|', p.polcmd, p.polpermissive, r.names,
    regexp_replace(replace(coalesce(pg_get_expr(p.polqual, p.polrelid), '-'), 'public.', ''), '\s+', ' ', 'g'),
    regexp_replace(replace(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'), 'public.', ''), '\s+', ' ', 'g')))
  FROM tables t JOIN pg_policy p ON p.polrelid = to_regclass('public.' || t.tbl)
  CROSS JOIN LATERAL (SELECT coalesce(string_agg(o.rolname, ',' ORDER BY o.rolname), 'public') AS names FROM pg_roles o WHERE o.oid = ANY (p.polroles)) r
  UNION ALL
  SELECT 'trigger ' || t.tbl || ': ' || g.tgname, md5(concat_ws('|', g.tgtype, g.tgenabled,
    (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C") FROM pg_attribute a WHERE a.attrelid = g.tgrelid AND a.attnum = ANY (g.tgattr::int2[])), g.tgqual IS NULL, f.proname))
  FROM tables t JOIN pg_trigger g ON g.tgrelid = to_regclass('public.' || t.tbl) AND NOT g.tgisinternal JOIN pg_proc f ON f.oid = g.tgfoid
  UNION ALL
  -- It keeps a retro in its team.
  SELECT 'function ' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')', md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')) || '|' || p.prosecdef)
  FROM pg_proc p WHERE p.pronamespace = to_regnamespace('public') AND p.proname = 'guard_action_review'
  UNION ALL
  SELECT 'row level security on ' || t.tbl, c.relrowsecurity::text FROM tables t JOIN pg_class c ON c.oid = to_regclass('public.' || t.tbl)
  UNION ALL
  -- What a deletion takes along, and what stops one. Two on the same column give one line that fits nothing.
  SELECT 'foreign key ' || k.name, string_agg(k.state, ' and ' ORDER BY k.state) FROM (
    SELECT c.relname || '.' || (SELECT string_agg(a.attname::text, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = f.conrelid AND a.attnum = ANY (f.conkey)) || ' -> ' || d.relname AS name,
      CASE f.confdeltype WHEN 'a' THEN 'no action' WHEN 'r' THEN 'restrict' WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' ELSE 'set default' END
        || CASE WHEN f.confupdtype <> 'a' THEN ', on update ' || f.confupdtype::text ELSE '' END
        || CASE WHEN f.convalidated THEN '' ELSE ', not validated' END || CASE WHEN f.condeferrable THEN ', deferrable' ELSE '' END
        || CASE WHEN c.relname = 'retros' AND d.relname = 'teams' AND f.conname <> 'retros_team_id_fkey' THEN ', another name' ELSE '' END AS state
    FROM pg_constraint f JOIN pg_class c ON c.oid = f.conrelid JOIN pg_class d ON d.oid = f.confrelid
    WHERE f.contype = 'f' AND (f.conrelid IN (SELECT to_regclass('public.' || tbl) FROM tables) OR f.confrelid IN (SELECT to_regclass('public.' || tbl) FROM tables))
  ) k GROUP BY k.name
),
-- As before 081 and as after it. Where there is a second value, both are right, before and after:
-- 081 leaves the rule for owners as it finds it, and it needs nothing of 076 to 080. Of those
-- everything is there or nothing.
expected (object, before, after, either) AS (
  VALUES
    ('foreign key action_items.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key invite_links.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key retro_card_reactions.retro_id -> retros', 'cascade', 'cascade', 'not there'),
    ('foreign key retro_cards.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retro_groups.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retro_mood_results.retro_id -> retros', 'cascade', 'cascade', 'not there'),
    ('foreign key retro_moods.retro_id -> retros', 'cascade', 'cascade', 'not there'),
    ('foreign key retro_notifications.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retro_notifications.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key retro_participants.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retro_polls.retro_id -> retros', 'cascade', 'cascade', 'not there'),
    ('foreign key retro_presence.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retro_templates.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key retro_votes.retro_id -> retros', 'cascade', 'cascade', NULL),
    ('foreign key retros.created_by -> users', 'no action', 'no action', NULL),
    ('foreign key retros.current_discussion_card_id -> retro_cards', 'set null', 'set null', NULL),
    ('foreign key retros.moderator_id -> users', 'set null', 'set null', NULL),
    ('foreign key retros.team_id -> teams', 'cascade', 'restrict', NULL),
    ('foreign key team_departures.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key team_members.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key team_notification_mutes.team_id -> teams', 'cascade', 'cascade', NULL),
    ('foreign key teams.owner_id -> users', 'no action', 'no action', NULL),
    ('function guard_action_review()', '8405585d957d5d23cd2f204aeded2270', '8405585d957d5d23cd2f204aeded2270', NULL),
    ('row level security on retros', 'true', 'true', NULL),
    ('row level security on teams', 'true', 'true', NULL),
    ('rule retros: Retro participants can view retro', '4537aa7c877ddf11f9231b5215ce4ab7', '4537aa7c877ddf11f9231b5215ce4ab7', NULL),
    ('rule retros: Team members can update retros', '92d10b2a2dff2c9ef518784076f22159', '92d10b2a2dff2c9ef518784076f22159', NULL),
    ('rule retros: Team members can view retros', '50e96f236a3ea5b8af9c8f2b8f30baa1', '50e96f236a3ea5b8af9c8f2b8f30baa1', NULL),
    ('rule retros: Users can create retros for their teams', 'baef251b534f9004a2798929ed41cfb6', 'baef251b534f9004a2798929ed41cfb6', NULL),
    ('rule retros: Users can view accessible retros', 'e3ec27a65d32c5b7ac98f3ac7866da7a', 'e3ec27a65d32c5b7ac98f3ac7866da7a', NULL),
    ('rule teams: Members and owners can view teams', '07685c0415d11ebe2cf86afa21d56f12', '07685c0415d11ebe2cf86afa21d56f12', NULL),
    ('rule teams: Owners can delete teams', '6ae77cfccc35f80b063cac8e6d589c01', '6ae77cfccc35f80b063cac8e6d589c01', 'not there'),
    ('rule teams: Owners can update teams', 'b7a0268ba15eae4c4dd89fe7f7e34703', 'b7a0268ba15eae4c4dd89fe7f7e34703', NULL),
    ('rule teams: Users can create teams', 'c0f18a359eb376e8be80140c2879ca6a', 'c0f18a359eb376e8be80140c2879ca6a', NULL),
    ('trigger retros: close_mood_check_in', '05a1b0e10f7b2df30f54150fcb94abdd', '05a1b0e10f7b2df30f54150fcb94abdd', 'not there'),
    ('trigger retros: close_polls_with_retro', '2d686a839590f3190b88b3aa2f5396c6', '2d686a839590f3190b88b3aa2f5396c6', 'not there'),
    ('trigger retros: guard_action_review', 'ec6af7ea28c8fa58df83adc226266d2b', 'ec6af7ea28c8fa58df83adc226266d2b', NULL),
    ('trigger retros: guard_moderator_id', '50ee50b10168a954f0653a3b53eb785d', '50ee50b10168a954f0653a3b53eb785d', NULL),
    ('trigger retros: guard_new_retro', 'c318d136a69798eeefde960a74a6f898', 'c318d136a69798eeefde960a74a6f898', NULL),
    ('trigger retros: guard_retro_changes', '3476c654146e21177d8537f270f20178', '3476c654146e21177d8537f270f20178', NULL),
    ('trigger retros: guard_retros_when_finished', 'b22c552549f7383decc1cca44ab1f611', 'b22c552549f7383decc1cca44ab1f611', NULL)
),
compared AS (
  SELECT e.object, e.before IS DISTINCT FROM e.after AS changes, e.object = 'rule teams: Owners can delete teams' AS stays, e.either IS NOT NULL AND e.object NOT LIKE 'rule%' AS playful,
    coalesce(f.state, 'not there') AS state,
    coalesce(f.state, 'not there') IN (e.before, coalesce(e.either, e.before)) AS as_before, -- never NULL: that would count as fine
    coalesce(f.state, 'not there') IN (e.after, coalesce(e.either, e.after)) AS as_after
  FROM expected e LEFT JOIN facts f ON f.object = e.object
),
unknown_objects AS (
  SELECT f.object FROM facts f WHERE NOT EXISTS (SELECT 1 FROM expected e WHERE e.object = f.object)
),
state AS (
  SELECT bool_and(as_after) AS after,
    bool_and(as_before OR as_after) AND count(*) FILTER (WHERE playful AND state = 'not there') IN (0, count(*) FILTER (WHERE playful)) AS known,
    CASE count(*) FILTER (WHERE playful AND state = 'not there') WHEN 0 THEN '076 to 080: there' WHEN count(*) FILTER (WHERE playful) THEN '076 to 080: not there'
      ELSE 'of 076 to 080 only a part: without ' || string_agg(object, ', ' ORDER BY object) FILTER (WHERE playful AND state = 'not there') END AS playful,
    string_agg(object || CASE WHEN object LIKE 'foreign key%' OR state = 'not there' THEN ' (' || state || ')' ELSE '' END, '; ' ORDER BY object) FILTER (WHERE NOT as_before AND NOT as_after) AS wrong,
    string_agg(object || ': ' || CASE WHEN object LIKE 'rule%' AND state <> 'not there' THEN 'there' ELSE state END, '; ' ORDER BY object) FILTER (WHERE changes OR stays) AS parts
  FROM compared
),
role AS (
  SELECT coalesce(bool_and(pg_has_role(current_user, c.relowner, 'USAGE')), false) AS owns
  FROM tables t JOIN pg_class c ON c.oid = to_regclass('public.' || t.tbl)
),
busy AS (
  SELECT count(*) AS n FROM pg_stat_activity a
  WHERE a.pid <> pg_backend_pid() AND a.datname = current_database() AND a.backend_type = 'client backend'
    AND a.xact_start < now() - interval '3 seconds' AND a.state <> 'idle'
),
orphans AS (
  SELECT count(*) AS n FROM public.retros r WHERE r.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.teams t WHERE t.id = r.team_id)
),
numbers (id, what, n) AS (
  SELECT 'N-01', 'teams', (SELECT count(*) FROM public.teams)
  UNION ALL SELECT 'N-02', 'of these, without a retro: after 081 only these can be deleted', (SELECT count(*) FROM public.teams t WHERE NOT EXISTS (SELECT 1 FROM public.retros r WHERE r.team_id = t.id))
  UNION ALL SELECT 'N-03', 'memberships', (SELECT count(*) FROM public.team_members)
  UNION ALL SELECT 'N-04', 'retros', (SELECT count(*) FROM public.retros)
  UNION ALL SELECT 'N-05', 'of these, archived', (SELECT count(*) FROM public.retros WHERE archived_at IS NOT NULL)
  UNION ALL SELECT 'N-06', 'of these, finished and not archived', (SELECT count(*) FROM public.retros WHERE archived_at IS NULL AND phase = 'summary')
  UNION ALL SELECT 'N-07', 'retros without a team; 081 does not concern them', (SELECT count(*) FROM public.retros WHERE team_id IS NULL)
  UNION ALL SELECT 'N-08', 'participants', (SELECT count(*) FROM public.retro_participants)
  UNION ALL SELECT 'N-09', 'cards', (SELECT count(*) FROM public.retro_cards)
  UNION ALL SELECT 'N-10', 'votes', (SELECT count(*) FROM public.retro_votes)
  UNION ALL SELECT 'N-11', 'groups', (SELECT count(*) FROM public.retro_groups)
  UNION ALL SELECT 'N-12', 'action items', (SELECT count(*) FROM public.action_items)
),
verdict AS (
  SELECT CASE
    WHEN (SELECT count(*) FROM unknown_objects) > 0 OR NOT s.known OR (SELECT n FROM orphans) > 0 THEN 'STOP'
    WHEN s.after THEN 'IN PLACE'
    WHEN NOT (SELECT owns FROM role) THEN 'STOP'
    WHEN (SELECT n FROM busy) > 0 THEN 'WAIT'
    ELSE 'GO' END AS status
  FROM state s
)
SELECT check_id, status, what, details FROM (
  SELECT 'Q-00' AS check_id, v.status, 'migration 081' AS what, s.parts || '; ' || s.playful AS details FROM verdict v, state s
  UNION ALL
  SELECT 'Q-01', CASE WHEN s.known THEN 'ok' ELSE 'unexpected' END, 'rules, triggers and foreign keys of teams and retros as the migrations create them', CASE WHEN s.known THEN 'all known' ELSE concat_ws('; ', s.wrong, CASE WHEN s.playful LIKE 'of%' THEN s.playful END) END FROM state s
  UNION ALL
  SELECT 'Q-02', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, 'rules, triggers and foreign keys that no migration creates',
    coalesce(string_agg(object, '; ' ORDER BY object), 'none') FROM unknown_objects
  UNION ALL
  SELECT 'Q-03', CASE WHEN n = 0 THEN 'ok' ELSE 'unexpected' END, 'retros whose team does not exist', n::text FROM orphans
  UNION ALL
  SELECT 'Q-04', CASE WHEN owns THEN 'ok' ELSE 'unexpected' END, 'this role may change the tables', current_user::text FROM role
  UNION ALL
  SELECT 'Q-05', CASE WHEN n = 0 THEN 'ok' ELSE 'wait' END, 'transactions open for more than 3 seconds', n::text FROM busy
  UNION ALL
  SELECT id, 'info', what, n::text FROM numbers
) x ORDER BY check_id LIKE 'N%', check_id;
