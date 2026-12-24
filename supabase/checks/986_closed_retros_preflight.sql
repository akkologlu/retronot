-- ============================================================================
-- 986_closed_retros_preflight.sql
--
-- Read-only look at a database before and after migration 075. One SELECT. It
-- returns names of database objects and numbers: no names of people, no texts, no
-- addresses, no ids. See docs/database-readiness.md, section 17.
--
-- Q-00 is the answer:
--   GO         : 075 can run now
--   WAIT       : nothing is wrong, but somebody is saving; run this again
--   STOP       : a rule, function or trigger is not as the migrations create it;
--                details names them; do not run 075
--   IN PLACE   : 075 is there, completely
--   UNDONE     : 075 was undone with rollback_075; it can run again
-- ============================================================================
WITH
tables (tbl) AS (
  VALUES ('retros'), ('retro_cards'), ('retro_groups'), ('retro_votes'), ('action_items'), ('retro_templates')
),
-- Everything on these tables that decides who may do what, as a fingerprint. Spaces,
-- line ends and "public." do not count: they depend on how a file was run.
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
  -- With the rights it runs with: a guard that ran as its owner would let everything through.
  SELECT 'function ' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')', md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')) || '|' || p.prosecdef)
  FROM pg_proc p WHERE p.pronamespace = to_regnamespace('public')
  UNION ALL
  SELECT 'row level security on ' || t.tbl, c.relrowsecurity::text FROM tables t JOIN pg_class c ON c.oid = to_regclass('public.' || t.tbl)
),
-- As before 075, as after it, and as after rollback_075 where that differs from after.
-- NULL in the first two: not there.
expected (object, before, after, undone) AS (
  VALUES
    ('function dissolve_group_if_empty(uuid)', '5510831d0166bc751666e60bdc7f3360', '12f099ad117d3defbe5249bf4dd83c54', '5510831d0166bc751666e60bdc7f3360'),
    ('function guard_action_item_resolution()', '155d10b2029131e5c2c6fa7d17e87925', '155d10b2029131e5c2c6fa7d17e87925', NULL),
    ('function guard_action_items()', NULL, 'de441a0cad1c7af69698d9fa0d963e75', 'gone'),
    ('function guard_action_review()', '8405585d957d5d23cd2f204aeded2270', '8405585d957d5d23cd2f204aeded2270', NULL),
    ('function guard_groups()', NULL, '29b1512dd33b711fde4a645896751f3c', 'gone'),
    ('function guard_moderator_id()', '0353bbc8e09bea229dd5f9b261367008', '0353bbc8e09bea229dd5f9b261367008', NULL),
    ('function guard_new_retro()', 'f239edc4e0d40b6db5ab1ce9f7e8b880', 'f239edc4e0d40b6db5ab1ce9f7e8b880', NULL),
    ('function guard_retro_changes()', 'dc493a1d7f30b11d50956c956336269b', 'dc493a1d7f30b11d50956c956336269b', NULL),
    ('function guard_retros_when_finished()', NULL, '038bf0f67dff66a5a18556718b0bfd30', 'gone'),
    ('function guard_votes()', '900b591dddf8364dcb8e136e7a501422', '900b591dddf8364dcb8e136e7a501422', NULL),
    ('function handle_group_dissolution()', '3d41d063c98cf7564847c018beb80b6f', '3d41d063c98cf7564847c018beb80b6f', NULL),
    ('function is_team_member(uuid)', 'd042982c2197501930ed1c2202024f22', 'd042982c2197501930ed1c2202024f22', NULL),
    ('function my_retro_ids()', '76cdcf2fa8de445c36e50bfc1534c284', '76cdcf2fa8de445c36e50bfc1534c284', NULL),
    ('function protect_card_owner()', '81454f1aa921ad130c7a18157b8e15af', '81454f1aa921ad130c7a18157b8e15af', NULL),
    ('function protect_cards_by_phase()', NULL, '7cc9c09b7052e74b02aa672be805ca91', 'gone'),
    ('function resolve_previous_action_item(uuid, uuid, text)', 'd44106f8b082aeec332b2faec57f7827', '699c3a8b6c1273b253a12688d34676a4', 'd44106f8b082aeec332b2faec57f7827'),
    ('function takes_part_in_retro(uuid, uuid)', '256285c43eec72858f5a57c523f188db', '256285c43eec72858f5a57c523f188db', NULL),
    ('function voting_is_open(uuid, uuid, uuid)', '13ac0b8232e26b9892aa975db1b7e1bb', '13ac0b8232e26b9892aa975db1b7e1bb', NULL),
    ('row level security on action_items', 'true', 'true', NULL),
    ('row level security on retro_cards', 'true', 'true', NULL),
    ('row level security on retro_groups', 'true', 'true', NULL),
    ('row level security on retro_templates', 'true', 'true', NULL),
    ('row level security on retro_votes', 'true', 'true', NULL),
    ('row level security on retros', 'true', 'true', NULL),
    ('rule action_items: Moderators can create action items', 'a2a775649130623cdfd4f94755c584e4', 'a2a775649130623cdfd4f94755c584e4', NULL),
    ('rule action_items: Moderators can delete action items', '3d7e20e5c22442712709adec04f91488', '3d7e20e5c22442712709adec04f91488', NULL),
    ('rule action_items: Participants can update action items', 'e8fd099f78ca7c942208f3562bebc35b', 'e8fd099f78ca7c942208f3562bebc35b', NULL),
    ('rule action_items: Participants can view action items', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule action_items: Team members can update action items', 'e8d0132a9e8ec82d53ef049e079c2488', 'e8d0132a9e8ec82d53ef049e079c2488', NULL),
    ('rule action_items: Team members can view action items', '78333731dabf233ba3c105295dac5d24', '78333731dabf233ba3c105295dac5d24', NULL),
    ('rule retro_cards: Author can reveal card', '07b3fab6882f4f650a79818e17c20c19', '07b3fab6882f4f650a79818e17c20c19', NULL),
    ('rule retro_cards: Authors can delete own cards', '073b9442ca329a401b4b529ec6bcb910', '073b9442ca329a401b4b529ec6bcb910', NULL),
    ('rule retro_cards: Participants can create cards', '4a11bf81bb4fd1d1d6a18092cab63548', '4a11bf81bb4fd1d1d6a18092cab63548', NULL),
    ('rule retro_cards: Participants can update any card', '60f1f5c1e211ab50bc84d04194d082c9', '60f1f5c1e211ab50bc84d04194d082c9', NULL),
    ('rule retro_cards: Participants can view cards', 'd60349325607955ae54e0df3bddfd4ed', 'd60349325607955ae54e0df3bddfd4ed', NULL),
    ('rule retro_cards: Team members can view cards', 'a9897b0d8a76e3432bb09025e6ecfa08', 'a9897b0d8a76e3432bb09025e6ecfa08', NULL),
    ('rule retro_groups: Participants can create groups', 'e83d416bbd4a794c522c624c2b625059', 'e83d416bbd4a794c522c624c2b625059', NULL),
    ('rule retro_groups: Participants can delete groups', '97227ad35e14988a165d2e401ac724b3', '97227ad35e14988a165d2e401ac724b3', NULL),
    ('rule retro_groups: Participants can update groups', '08a8c46a4eb99d696e4e32fd48ee8db3', '08a8c46a4eb99d696e4e32fd48ee8db3', NULL),
    ('rule retro_groups: Participants can view groups', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule retro_templates: Team members can create templates', '61f5074e3384bc233fabab1ebbf62e2a', '61f5074e3384bc233fabab1ebbf62e2a', NULL),
    ('rule retro_templates: Team members can view templates', '15e6cec7f3ba7225e3b7371b5195f6b2', '15e6cec7f3ba7225e3b7371b5195f6b2', NULL),
    ('rule retro_templates: Template creator can delete', 'c4e4f066f4158d8d0913dcdf3292958b', 'cdd67e0cb0c6d61592f90d3a6e34088c', NULL),
    ('rule retro_templates: Template creator can update', 'f26f4bcfa05ffc20431c1ed8db793859', '7f0aff298f3dbf2c34b5027f9e543476', NULL),
    ('rule retro_votes: Participants can retract votes', '9fed54d03f22d21701406620c033c12d', '9fed54d03f22d21701406620c033c12d', NULL),
    ('rule retro_votes: Participants can view votes', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule retro_votes: Participants can vote', 'f42d39069388566e4e1a0f793ca9693e', 'f42d39069388566e4e1a0f793ca9693e', NULL),
    ('rule retros: Retro participants can view retro', '4537aa7c877ddf11f9231b5215ce4ab7', '4537aa7c877ddf11f9231b5215ce4ab7', NULL),
    ('rule retros: Team members can update retros', '92d10b2a2dff2c9ef518784076f22159', '92d10b2a2dff2c9ef518784076f22159', NULL),
    ('rule retros: Team members can view retros', '50e96f236a3ea5b8af9c8f2b8f30baa1', '50e96f236a3ea5b8af9c8f2b8f30baa1', NULL),
    ('rule retros: Users can create retros for their teams', 'baef251b534f9004a2798929ed41cfb6', 'baef251b534f9004a2798929ed41cfb6', NULL),
    ('rule retros: Users can view accessible retros', 'e3ec27a65d32c5b7ac98f3ac7866da7a', 'e3ec27a65d32c5b7ac98f3ac7866da7a', NULL),
    ('trigger action_items: guard_action_item_resolution', '102e228ea8c2bb24dc1ceea0d108da16', '102e228ea8c2bb24dc1ceea0d108da16', NULL),
    ('trigger action_items: guard_action_items', NULL, '28e4f28adb3c8de1c3ad11c3c61db728', 'gone'),
    ('trigger retro_cards: no_content_overwrite', '4d884835f1f115511264d62048e304b0', '4d884835f1f115511264d62048e304b0', NULL),
    ('trigger retro_cards: no_unreveal', '121c6a2700b114fb135e6ae145083718', '121c6a2700b114fb135e6ae145083718', NULL),
    ('trigger retro_cards: on_group_dissolution', '43c2c064530fd1f39a705d01fb7c408b', '43c2c064530fd1f39a705d01fb7c408b', NULL),
    ('trigger retro_cards: protect_card_owner', 'dd1a11dedcc60eba6d224b1747d2f20e', 'dd1a11dedcc60eba6d224b1747d2f20e', NULL),
    ('trigger retro_cards: protect_cards_by_phase', NULL, '1a1bda0db95d92c34a8a76000959f2f2', 'gone'),
    ('trigger retro_groups: guard_groups', NULL, '45d32d2b51432af1057dd8bd9e5ba377', 'gone'),
    ('trigger retro_votes: a_guard_votes', '0f11b33e8116d056b8616593e587d9d2', '0f11b33e8116d056b8616593e587d9d2', NULL),
    ('trigger retro_votes: enforce_vote_limit', 'c43b2910a97d7bad136069d546ba3125', 'c43b2910a97d7bad136069d546ba3125', NULL),
    ('trigger retros: guard_action_review', 'ec6af7ea28c8fa58df83adc226266d2b', 'ec6af7ea28c8fa58df83adc226266d2b', NULL),
    ('trigger retros: guard_moderator_id', '50ee50b10168a954f0653a3b53eb785d', '50ee50b10168a954f0653a3b53eb785d', NULL),
    ('trigger retros: guard_new_retro', 'c318d136a69798eeefde960a74a6f898', 'c318d136a69798eeefde960a74a6f898', NULL),
    ('trigger retros: guard_retro_changes', '3476c654146e21177d8537f270f20178', '3476c654146e21177d8537f270f20178', NULL),
    ('trigger retros: guard_retros_when_finished', NULL, 'b22c552549f7383decc1cca44ab1f611', 'gone')
),
-- Production is older than the migrations and lacks this rule. "Team members can
-- update action items" covers it, and 075 decides what can be changed.
known_differences (object, state) AS (
  VALUES ('rule action_items: Participants can update action items', NULL::text)
),
compared AS (
  SELECT e.object, e.before IS DISTINCT FROM e.after AS changes,
    f.state IS NOT DISTINCT FROM e.before AS as_before,
    f.state IS NOT DISTINCT FROM e.after AS as_after,
    CASE WHEN e.undone IS NULL THEN f.state IS NOT DISTINCT FROM e.after ELSE coalesce(f.state, 'gone') = e.undone END AS as_undone
  FROM expected e LEFT JOIN facts f ON f.object = e.object
  WHERE f.object IS NOT NULL OR NOT EXISTS (SELECT 1 FROM known_differences k WHERE k.object = e.object AND k.state IS NULL)
),
-- Rules add up, and a trigger can do anything: one that is not known counts as much as one that is wrong.
unknown_objects AS (
  SELECT f.object FROM facts f
  WHERE f.object NOT LIKE 'function %' AND NOT EXISTS (SELECT 1 FROM expected e WHERE e.object = f.object)
),
state AS (
  SELECT bool_and(as_before) AS before, bool_and(as_after) AS after, bool_and(as_undone) AS undone,
    string_agg(object, '; ' ORDER BY object) FILTER (WHERE NOT as_before AND NOT as_after AND NOT as_undone) AS wrong,
    count(*) FILTER (WHERE changes AND as_after) AS there, count(*) FILTER (WHERE changes) AS parts
  FROM compared
),
busy AS (
  SELECT count(*) AS n FROM pg_stat_activity a
  WHERE a.pid <> pg_backend_pid() AND a.datname = current_database() AND a.backend_type = 'client backend'
    AND a.xact_start < now() - interval '3 seconds' AND a.state <> 'idle'
),
numbers (id, what, n) AS (
  SELECT 'I-01', 'finished retros that are not archived; 075 closes them except for completing actions', (SELECT count(*) FROM public.retros WHERE phase = 'summary' AND archived_at IS NULL)
  UNION ALL SELECT 'I-02', 'archived retros; 075 makes them read only', (SELECT count(*) FROM public.retros WHERE archived_at IS NOT NULL)
  UNION ALL SELECT 'I-03', 'of these, not finished', (SELECT count(*) FROM public.retros WHERE archived_at IS NOT NULL AND phase IS DISTINCT FROM 'summary')
  UNION ALL SELECT 'I-04', 'retros changed to another phase during the last hour', (SELECT count(*) FROM public.retros WHERE phase_started_at > now() - interval '1 hour')
  UNION ALL SELECT 'I-05', 'actions with a card of another retro; they stay as they are',
    (SELECT count(*) FROM public.action_items a JOIN public.retro_cards c ON c.id = a.card_id WHERE c.retro_id IS DISTINCT FROM a.retro_id)
  UNION ALL SELECT 'I-06', 'templates of people who are not in the team; after 075 only an administrator can change them',
    (SELECT count(*) FROM public.retro_templates t WHERE NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = t.team_id AND m.user_id = t.created_by))
),
verdict AS (
  SELECT CASE
    WHEN (SELECT count(*) FROM unknown_objects) > 0 THEN 'STOP'
    WHEN s.after THEN 'IN PLACE'
    WHEN s.undone THEN 'UNDONE'
    WHEN NOT s.before THEN 'STOP'
    WHEN current_setting('TimeZone') NOT IN ('UTC', 'Etc/UTC') THEN 'STOP'
    WHEN (SELECT n FROM busy) > 0 THEN 'WAIT'
    ELSE 'GO' END AS status
  FROM state s
)
SELECT check_id, status, what, details FROM (
  SELECT 'Q-00' AS check_id, v.status, 'migration 075' AS what, s.there || ' of ' || s.parts || ' parts are there' AS details FROM verdict v, state s
  UNION ALL
  SELECT 'Q-01', CASE WHEN s.wrong IS NULL AND (s.before OR s.after OR s.undone) THEN 'ok' ELSE 'unexpected' END,
    'rules, functions and triggers as the migrations create them',
    coalesce(s.wrong, CASE WHEN s.before THEN 'as before 075' WHEN s.after THEN 'as after 075' WHEN s.undone THEN 'as after rollback_075'
      ELSE 'a mixture: ' || (SELECT string_agg(object, '; ' ORDER BY object) FROM compared WHERE changes AND as_after) || ' already there' END) FROM state s
  UNION ALL
  SELECT 'Q-02', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, 'rules and triggers that no migration creates',
    coalesce(string_agg(object, '; ' ORDER BY object), 'none') FROM unknown_objects
  UNION ALL
  SELECT 'Q-03', CASE WHEN n = 0 THEN 'ok' ELSE 'wait' END, 'transactions open for more than 3 seconds', n::text FROM busy
  UNION ALL
  SELECT 'Q-04', CASE WHEN current_setting('TimeZone') IN ('UTC', 'Etc/UTC') THEN 'ok' ELSE 'unexpected' END, 'time zone', current_setting('TimeZone')
  UNION ALL
  SELECT id, 'info', what, n::text FROM numbers
) x ORDER BY check_id LIKE 'I%', check_id;
