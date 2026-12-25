-- Read-only: may migrations 076 to 080 (check-in, card designs, reactions, polls) be applied?
-- Run it in the SQL editor before the first of them, and again after the last.
--
-- blocker: do not apply. review: look at it first. info: for the record.
WITH rel AS (
  SELECT c.oid, c.relname::text AS name, c.reltuples::bigint AS estimate, c.relrowsecurity
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'S')
),
needed (name) AS (VALUES ('takes_part_in_retro(uuid, uuid)'), ('still_takes_part(uuid, uuid)'), ('board_cards(uuid)'), ('protect_cards_by_phase()')),
ours (migration, name) AS (VALUES ('076', 'retro_moods'), ('076', 'retro_mood_results'), ('078', 'retro_card_reactions'),
  ('078', 'retro_card_reactions_rev'), ('079', 'retro_polls'), ('079', 'retro_poll_answers')),
our_functions (migration, name) AS (VALUES ('076', 'retro_mood(uuid)'), ('076', 'set_retro_mood(uuid, text)'), ('076', 'close_mood_check_in()'), ('076', 'delete_expired_moods()'),
  ('077', 'set_card_theme(uuid, text)'), ('077', 'board_cards_themed(uuid)'), ('078', 'card_reactions(uuid, uuid[])'), ('078', 'set_card_reaction(uuid, text, boolean)'),
  ('079', 'poll_options_are_valid(text[])'), ('079', 'polls_of_retro(uuid)'), ('079', 'finish_poll(uuid)'), ('079', 'hold_moderated_retro(uuid)'),
  ('079', 'start_poll(uuid, uuid, text, text[])'), ('079', 'close_poll(uuid)'), ('079', 'answer_poll(uuid, integer)'), ('079', 'close_polls_with_retro()'), ('079', 'delete_expired_poll_answers()'), ('080', 'playful_offers()'), ('080', 'playful_state(uuid, text[], uuid[])')),
state AS (
  SELECT m.migration,
    (SELECT count(*) FROM ours o WHERE o.migration = m.migration AND EXISTS (SELECT 1 FROM rel WHERE rel.name = o.name))
    + (SELECT count(*) FROM our_functions f WHERE f.migration = m.migration AND to_regprocedure('public.' || f.name) IS NOT NULL)
    + CASE WHEN m.migration = '077' AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.retro_cards') AND a.attname = 'theme' AND NOT a.attisdropped) THEN 1 ELSE 0 END AS found,
    (SELECT count(*) FROM ours o WHERE o.migration = m.migration) + (SELECT count(*) FROM our_functions f WHERE f.migration = m.migration)
    + CASE WHEN m.migration = '077' THEN 1 ELSE 0 END AS wanted
  FROM (VALUES ('076'), ('077'), ('078'), ('079'), ('080')) AS m (migration)
)
SELECT 'G-01' AS check_id, 'blocker' AS severity, 'Migrations 074 and 075 are in place' AS what,
  CASE WHEN count(*) FILTER (WHERE to_regprocedure('public.' || name) IS NULL) = 0 THEN 'ok' ELSE 'STOP' END AS status,
  coalesce('missing: ' || string_agg(name, ', ') FILTER (WHERE to_regprocedure('public.' || name) IS NULL), 'all there') AS details
FROM needed
UNION ALL
SELECT 'G-02', 'blocker', 'The cards cannot be read or changed as a whole table (070)',
  CASE WHEN bool_or(has_table_privilege(r.rolname, 'public.retro_cards', p)) THEN 'STOP' ELSE 'ok' END,
  coalesce(string_agg(r.rolname || ' ' || p, ', ') FILTER (WHERE has_table_privilege(r.rolname, 'public.retro_cards', p)), 'closed')
FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT', 'UPDATE']) AS p WHERE r.rolname IN ('anon', 'authenticated')
UNION ALL
SELECT 'G-03', 'review', 'Migration ' || migration || ' is there completely or not at all',
  CASE WHEN found IN (0, wanted) THEN 'ok' ELSE 'LOOK' END,
  CASE found WHEN 0 THEN 'not applied' WHEN wanted THEN 'applied' ELSE found || ' of ' || wanted || ' parts: something with these names exists already' END
FROM state
UNION ALL
-- A policy that starts with everything of the table would let the design out.
SELECT 'G-04', 'blocker', 'No other function returns whole rows of retro_cards to people',
  CASE WHEN count(*) = 0 THEN 'ok' ELSE 'STOP' END, coalesce(string_agg(p.proname, ', '), 'none')
FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  AND p.prorettype = (SELECT t.oid FROM pg_type t WHERE t.typrelid = to_regclass('public.retro_cards'))
UNION ALL
SELECT 'G-05', 'info', 'Size of the tables that are touched for a moment (estimates)', 'info',
  string_agg(name || ' ' || greatest(estimate, 0), ', ' ORDER BY name)
FROM rel WHERE name IN ('retros', 'retro_cards')
UNION ALL
SELECT 'G-06', 'info', 'Requests that hold those tables right now for more than 5 seconds', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'LOOK' END,
  count(DISTINCT a.pid) || ' found; the migrations wait 5 seconds and then change nothing'
FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation IN (to_regclass('public.retros'), to_regclass('public.retro_cards')) AND a.pid <> pg_backend_pid() AND a.xact_start < now() - interval '5 seconds'
UNION ALL
SELECT 'G-07', 'blocker', 'pg_cron is on or can be turned on (076 and 079 delete old answers every hour)', CASE WHEN bool_or(x.there) THEN 'ok' ELSE 'STOP' END,
  CASE WHEN bool_or(x.there AND x.n = 1) THEN 'on' WHEN bool_or(x.there) THEN 'available; 076 turns it on' ELSE 'not available' END
FROM (VALUES (1, to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL), (2, EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron'))) AS x (n, there)
ORDER BY 1, 3;
