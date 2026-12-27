-- ============================================================================
-- 995_verify_production_readiness.sql
--
-- Read-only schema readiness check for the RetroNot database.
-- See docs/database-readiness.md for how to run it and read the results.
--
-- What it does
--   * One SELECT statement that inspects catalog metadata (pg_catalog) and
--     returns one result table:
--       check_id, category, check_name, requirement, status, expected, actual,
--       recommendation
--   * status is PASS, FAIL, WARN or UNKNOWN; requirement is "required" or
--     "informational". SUM-00 summarizes the required checks only.
--   * A missing object produces a FAIL row; it does not stop the script.
--     Objects are looked up in pg_class / pg_proc / pg_namespace directly, not
--     through to_regclass() or to_regprocedure(), which raise an error when the
--     current role lacks USAGE on the schema.
--
-- What it does not do
--   * It changes nothing: no DDL, no DML, no grants, no NOTIFY, no helper
--     objects. It calls no application function.
--   * It reads no application rows (users, cards, sessions, tokens, ...).
--     The only rows it reads are configuration: whether a public avatars
--     bucket exists (storage.buckets), which migration versions are recorded
--     (supabase_migrations.schema_migrations), and whether the two hourly jobs
--     of 076 and 079 are there (cron.job). They are read through
--     query_to_xml() as counts, and only after the catalog shows that the
--     current role can read the needed columns and that row level security
--     cannot hide rows from it. Otherwise the check is UNKNOWN.
--   * It prints no policy or function bodies.
--   * It cannot prove that authorization or realtime delivery works at
--     runtime. Checks marked "heuristic" compare definition text; the others
--     compare catalog structure.
--
-- Expected state: the 029 baseline (or 001-028) followed by 030-083 (082 is not used).
-- Keep this file in step with new migrations.
-- ============================================================================

WITH
me AS (
  SELECT r.rolsuper, r.rolbypassrls
  FROM pg_roles r
  WHERE r.rolname = current_user
),

roles AS (
  SELECT
    (SELECT oid FROM pg_roles WHERE rolname = 'authenticated') AS authenticated_oid,
    (SELECT oid FROM pg_roles WHERE rolname = 'anon')          AS anon_oid
),

rel AS (
  SELECT n.nspname, n.oid AS nsp_oid, c.relname, c.oid, c.relkind, c.relowner,
         c.relrowsecurity, c.relforcerowsecurity, c.relreplident
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
),

pub AS (
  SELECT relname AS tbl, oid FROM rel WHERE nspname = 'public'
),

attnum AS (
  SELECT a.attrelid, a.attname, a.attnum
  FROM pg_attribute a
  WHERE a.attnum > 0 AND NOT a.attisdropped
),

fn AS (
  SELECT p.oid, n.nspname, p.proname, replace(oidvectortypes(p.proargtypes), 'public.', '') AS argtypes -- the same with any search_path
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
),

-- ---------------------------------------------------------------------------
-- Expectations derived from the migrations and from src/types/supabase.ts
-- ---------------------------------------------------------------------------
expected_tables (ord, tbl, source) AS (
  VALUES
    (1,  'users',              '001 / 029'),
    (2,  'teams',              '001 / 029'),
    (3,  'team_members',       '001 / 029'),
    (4,  'retros',             '001 / 029'),
    (5,  'retro_participants', '001 / 029'),
    (6,  'retro_cards',        '001 / 029'),
    (7,  'retro_groups',       '001 / 029'),
    (8,  'retro_votes',        '001 / 029'),
    (9,  'action_items',       '001 / 029'),
    (10, 'invite_links',       '001 / 029'),
    (11, 'retro_templates',    '040'),
    (12, 'retro_presence',     '058'),
    (13, 'team_departures',    '074'),
    (14, 'retro_moods',        '076'),
    (15, 'retro_mood_results', '076'),
    (16, 'retro_card_reactions', '078'),
    (17, 'retro_polls',        '079'),
    (18, 'retro_poll_answers', '079'),
    (31, 'retro_card_same',    '086'),
    (32, 'retro_builds',       '089'),
    (33, 'retro_words',        '090')
),

-- nn: the application relies on NOT NULL. A nullable column is a WARN.
expected_columns (tbl, col, typ, nn) AS (
  VALUES
    ('users', 'id', 'uuid', true),
    ('users', 'email', 'text', true),
    ('users', 'full_name', 'text', false),
    ('users', 'avatar_url', 'text', false),
    ('users', 'created_at', 'timestamp with time zone', true),
    ('teams', 'id', 'uuid', true),
    ('teams', 'name', 'text', true),
    ('teams', 'owner_id', 'uuid', true),
    ('teams', 'created_at', 'timestamp with time zone', true),
    ('team_members', 'team_id', 'uuid', true),
    ('team_members', 'user_id', 'uuid', true),
    ('team_members', 'role', 'text', false),
    ('team_members', 'joined_at', 'timestamp with time zone', true),
    ('retros', 'id', 'uuid', true),
    ('retros', 'team_id', 'uuid', false),
    ('retros', 'name', 'text', true),
    ('retros', 'template_type', 'text', true),
    ('retros', 'config', 'jsonb', false),
    ('retros', 'phase', 'text', false),
    ('retros', 'created_by', 'uuid', false),
    ('retros', 'moderator_id', 'uuid', false),
    ('retros', 'current_discussion_card_id', 'uuid', false),
    ('retros', 'archived_at', 'timestamp with time zone', false),
    ('retros', 'phase_started_at', 'timestamp with time zone', false),
    ('retros', 'created_at', 'timestamp with time zone', true),
    ('retro_participants', 'id', 'uuid', true),
    ('retro_participants', 'retro_id', 'uuid', false),
    ('retro_participants', 'user_id', 'uuid', false),
    ('retro_participants', 'guest_name', 'text', false),
    ('retro_participants', 'guest_id', 'uuid', false),
    ('retro_participants', 'online', 'boolean', false),
    ('retro_participants', 'joined_at', 'timestamp with time zone', true),
    ('retro_cards', 'id', 'uuid', true),
    ('retro_cards', 'retro_id', 'uuid', false),
    ('retro_cards', 'author_id', 'uuid', false),
    ('retro_cards', 'participant_id', 'uuid', false),
    ('retro_cards', 'content', 'text', true),
    ('retro_cards', 'column_name', 'text', true),
    ('retro_cards', 'group_id', 'uuid', false),
    ('retro_cards', 'author_revealed', 'boolean', true),
    ('retro_cards', 'created_at', 'timestamp with time zone', true),
    ('retro_groups', 'id', 'uuid', true),
    ('retro_groups', 'retro_id', 'uuid', false),
    ('retro_groups', 'name', 'text', true),
    ('retro_groups', 'created_at', 'timestamp with time zone', true),
    ('retro_votes', 'id', 'uuid', true),
    ('retro_votes', 'retro_id', 'uuid', false),
    ('retro_votes', 'card_id', 'uuid', false),
    ('retro_votes', 'participant_id', 'uuid', false),
    ('retro_votes', 'created_at', 'timestamp with time zone', true),
    ('action_items', 'id', 'uuid', true),
    ('action_items', 'retro_id', 'uuid', false),
    ('action_items', 'card_id', 'uuid', false),
    ('action_items', 'content', 'text', true),
    ('action_items', 'completed', 'boolean', false),
    ('action_items', 'assigned_to_user_id', 'uuid', false),
    ('action_items', 'due_date', 'date', false),
    ('action_items', 'created_by', 'uuid', false),
    ('action_items', 'carried_over_from', 'uuid', false),
    ('action_items', 'created_at', 'timestamp with time zone', true),
    ('action_items', 'resolution', 'text', false),
    ('action_items', 'resolved_at', 'timestamp with time zone', false),
    ('invite_links', 'id', 'uuid', true),
    ('invite_links', 'team_id', 'uuid', false),
    ('invite_links', 'token', 'text', true),
    ('invite_links', 'expires_at', 'timestamp with time zone', false),
    ('invite_links', 'created_by', 'uuid', false),
    ('invite_links', 'created_at', 'timestamp with time zone', true),
    ('retro_templates', 'id', 'uuid', true),
    ('retro_templates', 'team_id', 'uuid', false),
    ('retro_templates', 'name', 'text', true),
    ('retro_templates', 'columns', 'jsonb', true),
    ('retro_templates', 'created_by', 'uuid', false),
    ('retro_templates', 'created_at', 'timestamp with time zone', true),
    ('retro_presence', 'retro_id', 'uuid', true),
    ('retro_presence', 'user_id', 'uuid', true),
    ('retro_presence', 'last_seen_at', 'timestamp with time zone', true),
    ('team_departures', 'team_id', 'uuid', true),
    ('team_departures', 'user_id', 'uuid', true),
    ('team_departures', 'left_at', 'timestamp with time zone', true),
    ('team_departures', 'removed_at', 'timestamp with time zone', false),
    ('retro_cards', 'theme', 'text', true),
    ('retro_moods', 'retro_id', 'uuid', true),
    ('retro_moods', 'user_id', 'uuid', true),
    ('retro_moods', 'mood', 'text', true),
    ('retro_moods', 'expires_at', 'timestamp with time zone', true),
    ('retro_mood_results', 'retro_id', 'uuid', true),
    ('retro_mood_results', 'answered', 'integer', true),
    ('retro_mood_results', 'counts', 'jsonb', false),
    ('retro_card_reactions', 'card_id', 'uuid', true),
    ('retro_card_reactions', 'user_id', 'uuid', true),
    ('retro_card_reactions', 'reaction', 'text', true),
    ('retro_card_reactions', 'retro_id', 'uuid', true),
    ('retro_polls', 'id', 'uuid', true),
    ('retro_polls', 'retro_id', 'uuid', true),
    ('retro_polls', 'position', 'integer', true),
    ('retro_polls', 'question', 'text', true),
    ('retro_polls', 'options', 'text[]', true),
    ('retro_polls', 'closed_at', 'timestamp with time zone', false),
    ('retro_polls', 'answered', 'integer', false),
    ('retro_polls', 'counts', 'integer[]', false),
    ('retro_poll_answers', 'poll_id', 'uuid', true),
    ('retro_poll_answers', 'user_id', 'uuid', true),
    ('retro_poll_answers', 'choice', 'smallint', true),
    ('retro_poll_answers', 'expires_at', 'timestamp with time zone', true),
    ('retro_cards', 'effect', 'text', true),
    ('retro_cards', 'sticker', 'text', true),
    ('retro_cards', 'kind', 'text', true),
    ('retro_cards', 'same_here', 'integer', true),
    ('retro_cards', 'same_rev', 'bigint', true),
    ('retro_cards', 'shown_author', 'uuid', false),
    ('retro_card_same', 'card_id', 'uuid', true),
    ('retro_card_same', 'user_id', 'uuid', true),
    ('retro_card_same', 'retro_id', 'uuid', true),
    ('retros', 'words', 'jsonb', false),
    ('retro_builds', 'retro_id', 'uuid', true),
    ('retro_builds', 'cohort', 'integer', true),
    ('retro_builds', 'stage', 'smallint', true),
    ('retro_words', 'retro_id', 'uuid', true),
    ('retro_words', 'user_id', 'uuid', true),
    ('retro_words', 'word', 'text', true),
    ('retro_words', 'expires_at', 'timestamp with time zone', true)
),

-- Unique keys the application or the migrations rely on.
-- on_conflict: used as an ON CONFLICT arbiter, so it must also be immediate
-- (PostgreSQL rejects deferrable arbiters) and valid and ready (otherwise it
-- is not considered at all).
expected_keys (id, tbl, cols, primary_only, on_conflict, name, used_by) AS (
  VALUES
    ('KEY-01', 'team_members', ARRAY['team_id', 'user_id'], true, true,
       'Primary key of public.team_members', 'ON CONFLICT in join_team_via_invite / join_team_via_retro'),
    ('KEY-02', 'retro_presence', ARRAY['retro_id', 'user_id'], true, true,
       'Primary key of public.retro_presence', 'ON CONFLICT in touch_participant (058)'),
    ('KEY-03', 'retro_participants', ARRAY['retro_id', 'user_id'], false, true,
       'Unique (retro_id, user_id) on public.retro_participants', 'upsert onConflict ''retro_id,user_id'' and join_team_via_retro'),
    ('KEY-05', 'team_departures', ARRAY['team_id', 'user_id'], true, true,
       'Primary key of public.team_departures', 'ON CONFLICT in cleanup_retro_participants_on_leave (074)'),
    ('KEY-06', 'retro_moods', ARRAY['retro_id', 'user_id'], true, true,
       'Primary key of public.retro_moods: one answer each', 'ON CONFLICT in set_retro_mood (076)'),
    ('KEY-07', 'retro_mood_results', ARRAY['retro_id'], true, true,
       'Primary key of public.retro_mood_results', 'ON CONFLICT in close_mood_check_in (076)'),
    ('KEY-08', 'retro_card_reactions', ARRAY['card_id', 'user_id', 'reaction'], true, true,
       'Primary key of public.retro_card_reactions: each counts once', 'ON CONFLICT in set_card_reaction (078)'),
    ('KEY-09', 'retro_poll_answers', ARRAY['poll_id', 'user_id'], true, true,
       'Primary key of public.retro_poll_answers: one answer each', 'ON CONFLICT in answer_poll (079)'),
    ('KEY-21', 'retro_card_same', ARRAY['card_id', 'user_id'], true, true,
       'Primary key of public.retro_card_same: each person counts once', 'ON CONFLICT in set_same_here (086)'),
    ('KEY-22', 'retro_builds', ARRAY['retro_id'], true, true,
       'Primary key of public.retro_builds', 'ON CONFLICT in start_build (089)'),
    ('KEY-23', 'retro_words', ARRAY['retro_id', 'user_id'], true, true,
       'Primary key of public.retro_words: one word each', 'ON CONFLICT in choose_word (090)'),
    ('KEY-04', 'invite_links', ARRAY['token'], false, false,
       'Unique token on public.invite_links', 'invite lookup by token')
),

-- Matched by columns, not by constraint name: names differ between the
-- incremental history (001-028) and the 029 baseline.
-- on_delete: c = CASCADE, n = SET NULL, r = RESTRICT, NULL = not checked.
expected_fks (id, tbl, col, ref_tbl, ref_col, on_delete, source) AS (
  VALUES
    ('FK-01', 'teams', 'owner_id', 'users', 'id', NULL, '001 / 029'),
    ('FK-02', 'team_members', 'team_id', 'teams', 'id', 'c', '001 / 029'),
    ('FK-03', 'team_members', 'user_id', 'users', 'id', 'c', '001 / 029'),
    ('FK-04', 'retros', 'team_id', 'teams', 'id', 'r', '081 (001 / 029: CASCADE)'), -- a team with retros stays
    ('FK-05', 'retros', 'created_by', 'users', 'id', NULL, '001 / 029'),
    ('FK-06', 'retros', 'moderator_id', 'users', 'id', 'n', '039'),
    ('FK-07', 'retros', 'current_discussion_card_id', 'retro_cards', 'id', 'n', '025 / 029 / 051'),
    ('FK-08', 'retro_participants', 'retro_id', 'retros', 'id', 'c', '001 / 029'),
    ('FK-09', 'retro_participants', 'user_id', 'users', 'id', NULL, '001 / 029'),
    ('FK-10', 'retro_cards', 'retro_id', 'retros', 'id', 'c', '001 / 029'),
    ('FK-11', 'retro_cards', 'group_id', 'retro_groups', 'id', 'n', '015 / 029'),
    ('FK-12', 'retro_groups', 'retro_id', 'retros', 'id', 'c', '001 / 029'),
    ('FK-13', 'retro_votes', 'retro_id', 'retros', 'id', 'c', '001 / 029'),
    ('FK-14', 'retro_votes', 'card_id', 'retro_cards', 'id', 'c', '001 / 029'),
    ('FK-15', 'action_items', 'retro_id', 'retros', 'id', 'c', '001 / 029'),
    ('FK-16', 'action_items', 'card_id', 'retro_cards', 'id', 'n', '059 (026 / 029: CASCADE)'),
    ('FK-17', 'action_items', 'assigned_to_user_id', 'users', 'id', 'n', '033'),
    ('FK-18', 'action_items', 'created_by', 'users', 'id', 'n', '033'),
    ('FK-19', 'action_items', 'carried_over_from', 'action_items', 'id', 'n', '049'),
    ('FK-20', 'invite_links', 'team_id', 'teams', 'id', 'c', '001 / 029'),
    ('FK-21', 'retro_templates', 'team_id', 'teams', 'id', 'c', '040'),
    ('FK-22', 'retro_presence', 'retro_id', 'retros', 'id', 'c', '058'),
    ('FK-23', 'retro_presence', 'user_id', 'users', 'id', 'c', '058'),
    -- What somebody did stays when their entry goes.
    ('FK-29', 'retro_votes', 'participant_id', 'retro_participants', 'id', 'n', '074 (001 / 029: CASCADE)'),
    ('FK-30', 'retro_cards', 'participant_id', 'retro_participants', 'id', 'n', '074 (001 / 029: CASCADE)'),
    ('FK-31', 'team_departures', 'team_id', 'teams', 'id', 'c', '074'),
    ('FK-32', 'team_departures', 'user_id', 'users', 'id', 'c', '074'),
    ('FK-33', 'retro_moods', 'retro_id', 'retros', 'id', 'c', '076'),
    ('FK-34', 'retro_moods', 'user_id', 'users', 'id', 'c', '076'),
    ('FK-35', 'retro_mood_results', 'retro_id', 'retros', 'id', 'c', '076'),
    ('FK-36', 'retro_card_reactions', 'card_id', 'retro_cards', 'id', 'c', '078'),
    ('FK-37', 'retro_card_reactions', 'user_id', 'users', 'id', 'c', '078'),
    ('FK-38', 'retro_card_reactions', 'retro_id', 'retros', 'id', 'c', '078'),
    ('FK-39', 'retro_polls', 'retro_id', 'retros', 'id', 'c', '079'),
    ('FK-40', 'retro_poll_answers', 'poll_id', 'retro_polls', 'id', 'c', '079'),
    ('FK-41', 'retro_poll_answers', 'user_id', 'users', 'id', 'c', '079'),
    ('FK-51', 'retro_card_same', 'card_id', 'retro_cards', 'id', 'c', '086'),
    ('FK-52', 'retro_card_same', 'user_id', 'users', 'id', 'c', '086'),
    ('FK-53', 'retro_card_same', 'retro_id', 'retros', 'id', 'c', '086'),
    ('FK-54', 'retro_cards', 'shown_author', 'users', 'id', 'n', '086'),
    ('FK-55', 'retro_builds', 'retro_id', 'retros', 'id', 'c', '089'),
    ('FK-56', 'retro_words', 'retro_id', 'retros', 'id', 'c', '090'),
    ('FK-57', 'retro_words', 'user_id', 'users', 'id', 'c', '090')
),

-- Functions the application calls through PostgREST (named arguments, so the
-- argument names are part of the contract) and functions the schema relies on.
-- security: 'definer' or 'invoker' when the migration requires it, NULL when
-- the mode does not matter for the function's behaviour.
-- fingerprint: text fragments the current definition contains and older
-- definitions with the same name do not (a heuristic, see the docs).
expected_functions (id, name, argtypes, identity_args, result, security, search_path,
                    fingerprint, called_by_app, revoke_anon, source) AS (
  VALUES
    ('FN-01', 'touch_participant', 'uuid', 'p_retro_id uuid', 'void', 'definer', true,
       ARRAY['retro_presence', 'on conflict', 'still_takes_part'], true, true, '074 (replaces 058)'),
    ('FN-02', 'mark_participant_away', 'uuid', 'p_retro_id uuid', 'void', 'definer', true,
       ARRAY['retro_presence', 'delete'], true, true, '058'),
    ('FN-03', 'claim_moderator', 'uuid', 'p_retro_id uuid', 'void', 'definer', true,
       ARRAY['retro_presence', '90 seconds', 'for update', 'archived_at', 'summary', 'still_takes_part'], true, true, '074 (replaces 042 / 054 / 058 / 068)'),
    ('FN-04', 'transfer_moderator', 'uuid, uuid', 'p_retro_id uuid, p_new_user_id uuid', 'void', 'definer', true,
       ARRAY['for update', 'hold_my_membership', 'still_takes_part', 'archived_at', 'summary'], true, true, '074 (replaces 058 / 068)'),
    -- Must run as the caller: it compares current_user with the API roles.
    ('FN-05', 'guard_moderator_id', '', '', 'trigger', 'invoker', false,
       ARRAY['moderator_id', 'current_user'], false, false, '058'),
    ('FN-06', 'check_retro_access', 'uuid', 'p_retro_id uuid',
       'TABLE(team_id uuid, team_name text, retro_name text, is_team_member boolean)', 'definer', true,
       ARRAY['team_members', 'retro_link_admits'], true, true, '074 (replaces 055)'),
    ('FN-07', 'join_team_via_invite', 'text', 'p_token text', 'void', 'definer', true,
       ARRAY['team_members', 'invite_admits', 'auth.uid()'], true, false, '074 (replaces 055)'),
    ('FN-08', 'join_team_via_retro', 'uuid', 'p_retro_id uuid', 'void', 'definer', true,
       ARRAY['team_members', 'retro_participants', 'retro_link_admits'], true, false, '074 (replaces 055)'),
    ('FN-09', 'dissolve_group_if_empty', 'uuid', 'p_group_id uuid', 'void', 'definer', true,
       ARRAY['takes_part_in_retro', 'retro_groups', 'archived_at is null', '''discuss'')'], true, false, '075 (replaces 051 / 074)'),
    ('FN-10', 'is_team_member', 'uuid', NULL, 'boolean', 'definer', true,
       ARRAY['team_members'], false, false, '021 / 029'),
    ('FN-11', 'can_create_retro', 'uuid', NULL, 'boolean', 'definer', true,
       ARRAY['team_members'], false, false, '022 / 029'),
    ('FN-12', 'check_vote_limit', '', '', 'trigger', 'definer', true,
       ARRAY['greatest', 'voteLimit'], false, false, '051 (replaces 034)'),
    ('FN-13', 'prevent_card_content_overwrite', '', '', 'trigger', NULL, false,
       ARRAY['author_id'], false, false, '051'),
    ('FN-14', 'prevent_unrevealing_card', '', '', 'trigger', NULL, false,
       ARRAY['author_revealed'], false, false, '051'),
    ('FN-15', 'cleanup_retro_participants_on_leave', '', '', 'trigger', 'definer', true,
       ARRAY['team_departures', 'removed_at', 'clock_timestamp()', 'auth.uid() is distinct from old.user_id'], false, false, '074 (replaces 046)'),
    ('FN-16', 'handle_new_user', '', '', 'trigger', 'definer', true,
       ARRAY['public.users'], false, false, '003 / 029'),
    ('FN-17', 'resolve_previous_action_item', 'uuid, uuid, text', 'p_retro_id uuid, p_item_id uuid, p_decision text',
       'jsonb', 'definer', true,
       ARRAY['auth.uid()', 'for update of r', 'for update of a', 'action_review_evidence', 'carried_over_from', 'v_retro.archived_at is not null'], true, true, '075 (replaces 059)'),
    -- Must run as the caller, like FN-05.
    ('FN-18', 'guard_action_item_resolution', '', '', 'trigger', 'invoker', true,
       ARRAY['resolution', 'carried_over_from', 'current_user', 'previousActionReview'], false, false, '062'),
    ('FN-19', 'guard_action_review', '', '', 'trigger', 'invoker', true,
       ARRAY['previousActionReview', 'current_user', 'action_review_can_start', 'action_review_is_required', 'TG_OP'], false, false, '062'),
    ('FN-20', 'action_review_is_valid', 'jsonb', 'p_review jsonb', 'boolean', 'invoker', true,
       ARRAY['retroName', 'count(DISTINCT', 'coalesce'], false, false, '059'),
    ('FN-21', 'action_review_evidence', 'uuid', 'p_action_id uuid', 'text', 'definer', true,
       ARRAY['ambiguous', 'action_review_is_valid', 'carried_over_from'], false, false, '059'),
    ('FN-22', 'reviewable_action_items', 'uuid', 'p_retro_id uuid', 'uuid[]', 'definer', true,
       ARRAY['auth.uid()', 'team_members', 'owner_id', 'required_action_items'], true, true, '059'),
    ('FN-23', 'action_review_can_start', 'uuid, jsonb', 'p_retro_id uuid, p_review jsonb', 'boolean', 'definer', true,
       ARRAY['reviewable_action_items', 'action_review_is_valid', 'jsonb_object_agg'], false, false, '062'),
    ('FN-24', 'required_action_items', 'uuid', 'p_retro_id uuid', 'uuid[]', 'definer', true,
       ARRAY['archived_at', 'action_review_is_valid', 'carried_over_from'], false, false, '059'),
    ('FN-25', 'action_review_is_required', 'uuid', 'p_retro_id uuid', 'boolean', 'definer', true,
       ARRAY['auth.uid()', 'moderator_id', 'required_action_items'], false, false, '059'),
    -- Visitors who are not signed in see an invitation too, so anon may call it.
    ('FN-26', 'invite_team_name', 'text', 'p_token text', 'text', 'definer', true,
       ARRAY['invite_admits', 'p_token'], true, false, '074 (replaces 066)'),
    -- Must run as the caller, like FN-05.
    ('FN-27', 'guard_retro_changes', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'moderator_id', 'archived_at', 'is distinct from old', 'old.archived_at is not null', '''discuss'', ''summary'''], false, false, '068'),
    ('FN-28', 'guard_votes', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'voting_is_open', 'TG_OP'], false, false, '068'),
    -- Called by FN-28 with the rights of the voter, so they need EXECUTE.
    ('FN-29', 'voting_is_open', 'uuid, uuid, uuid', 'p_retro_id uuid, p_participant_id uuid, p_card_id uuid', 'boolean', 'definer', true,
       ARRAY['auth.uid()', 'for share', 'for no key update', 'archived_at is null', '''vote''', 'retro_cards', 'takes_part_in_retro', 'still_takes_part'], true, true, '074 (replaces 068)'),
    -- Must run as the caller, like FN-05.
    ('FN-30', 'protect_card_owner', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'new.author_id = auth.uid()', 'v_allowed := old', 'old.author_id = auth.uid()', 'new is distinct from v_allowed', 'retro_groups'], false, false, '069'),
    -- The only way to the cards of others while people write, and to authors at any time.
    ('FN-31', 'board_cards', 'uuid', 'p_retro_id uuid',
       'TABLE(id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid, author_id uuid, author_revealed boolean, created_at timestamp with time zone)',
       'definer', true,
       ARRAY['auth.uid()', 'may_see_retro(x.id) as takes_part', 'texts_are_open or c.author_id = r.caller', 'author_revealed or c.author_id = r.caller', 'takes_part or (r.in_team and r.texts_are_open)'], true, true, '083 (replaces 069 / 074)'),
    -- An entry counts only together with being in the team. Called by the others, not through the API: SEC-01.
    ('FN-32', 'takes_part_in_retro', 'uuid, uuid', 'p_retro_id uuid, p_user_id uuid', 'boolean', 'definer', true,
       ARRAY['retro_participants', 'r.team_id is null', 'team_members'], false, false, '074'),
    ('FN-33', 'retro_link_admits', 'uuid, uuid', 'p_retro_id uuid, p_user_id uuid', 'boolean', 'definer', true,
       ARRAY['archived_at is null', '''summary''', 'd.removed_at is distinct from d.left_at', 'team_departures'], false, false, '074'),
    ('FN-34', 'invite_admits', 'text, uuid', 'p_token text, p_user_id uuid', 'uuid', 'definer', true,
       ARRAY['i.expires_at > clock_timestamp()', 'i.created_at <= clock_timestamp()', '25 hours', 'd.removed_at >= i.created_at', 'team_departures'], false, false, '074'),
    -- Must run as the caller, like FN-05.
    ('FN-35', 'guard_new_retro', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'new.created_by = auth.uid()', 'new.moderator_id', 'new.archived_at', 'new.created_at := now()'], false, false, '074'),
    ('FN-36', 'guard_new_invite', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'new.created_by = auth.uid()', 'new.token', '25 hours', 'hold_my_membership', 'v_now := clock_timestamp()', 'new.created_at := v_now'], false, false, '074'),
    ('FN-37', 'can_view_retro', 'uuid', NULL, 'boolean', 'definer', true,
       ARRAY['team_members', 'takes_part_in_retro'], false, false, '074'),
    ('FN-38', 'can_view_participants', 'uuid', NULL, 'boolean', 'definer', true,
       ARRAY['can_view_retro'], false, false, '074'),
    -- They keep a removal waiting until the request is saved.
    ('FN-39', 'still_takes_part', 'uuid, uuid', 'p_retro_id uuid, p_user_id uuid', 'boolean', 'definer', true,
       ARRAY['retro_participants', 'team_members', 'for key share', 'v_team_id is null'], false, false, '074'),
    -- Called by FN-36 with the rights of the inviter, so it needs EXECUTE.
    ('FN-40', 'hold_my_membership', 'uuid', 'p_team_id uuid', 'boolean', 'definer', true,
       ARRAY['auth.uid()', 'team_members', 'for key share'], true, true, '074'),
    -- Must run as the caller, like FN-05.
    ('FN-41', 'guard_action_items', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'v_archived', 'v_allowed := old', 'new is distinct from v_allowed', 'not v_moderates', '15 seconds', '''review'', ''discuss''', 'new.created_by is distinct from auth.uid()', 'team_members', 'c.retro_id = v_retro_id'], false, false, '075'),
    ('FN-42', 'protect_cards_by_phase', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'v_archived', '''review'', ''write'', ''group''', 'v_phase is distinct from ''group''', '= ''summary'''], false, false, '075'),
    ('FN-43', 'guard_groups', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'r.phase = ''group'' and r.archived_at is null', 'new is distinct from v_allowed'], false, false, '075'),
    ('FN-44', 'guard_retros_when_finished', '', '', 'trigger', 'invoker', true,
       ARRAY['current_user', 'old.phase = ''summary''', 'v_allowed.archived_at := new.archived_at', 'new is distinct from v_allowed'], false, false, '075'),
    -- 076 to 080. Answers are given about the caller and in total only, and totals from three answers on.
    ('FN-45', 'retro_mood', 'uuid', 'p_retro_id uuid', 'jsonb', 'definer', true,
       ARRAY['public.may_see_retro(r.id)', 'm.user_id = auth.uid()', '''counts'', null', 'auth.uid() and m.expires_at > now()', 'r.id and m.expires_at > now()', 'x.answered >= 3'], true, true, '083 (replaces 076)'),
    ('FN-46', 'set_retro_mood', 'uuid, text', 'p_retro_id uuid, p_mood text', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', 'r.phase = ''lobby'' and r.archived_at is null', 'for share', 'still_takes_part', 'on conflict', 'expires_at = excluded.expires_at', 'm.expires_at <= clock_timestamp()'], true, true, '076'),
    ('FN-47', 'close_mood_check_in', '', '', 'trigger', 'definer', true,
       ARRAY['delete from public.retro_moods', 'g.expires_at > clock_timestamp()', 'takes_part_in_retro', 'sum(c.n) >= 3', 'exception when others'], false, false, '076'),
    ('FN-48', 'set_card_theme', 'uuid, text', 'p_card_id uuid, p_theme text', 'text', 'definer', true,
       ARRAY['c.author_id = auth.uid()', 'takes_part_in_retro', '''review'', ''write'', ''group''', 'archived_at is null', 'for share', 'still_takes_part'], true, true, '077'),
    ('FN-49', 'card_reactions', 'uuid, uuid[]', 'p_retro_id uuid, p_card_ids uuid[]', 'TABLE(card_id uuid, counts jsonb, mine text[])', 'definer', true,
       ARRAY['public.may_see_retro(p_retro_id)', '''group'', ''vote'', ''discuss'', ''summary''', 'filter (where x.own)'], true, true, '083 (replaces 078)'),
    ('FN-50', 'set_card_reaction', 'uuid, text, boolean', 'p_card_id uuid, p_reaction text, p_on boolean', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', '''group'', ''vote'', ''discuss'') and r.archived_at is null', 'for share', 'still_takes_part', 'pg_advisory_xact_lock', 'on conflict do nothing', '> 5', 'filter (where x.own)'], true, true, '078'),
    ('FN-51', 'polls_of_retro', 'uuid', 'p_retro_id uuid', 'jsonb', 'definer', true,
       ARRAY['public.may_see_retro(p_retro_id)', 'p.id and a.expires_at > now()', 'a.user_id = auth.uid() and a.expires_at > now()', 'p.closed_at is not null and p.answered >= 3'], true, true, '083 (replaces 079)'),
    ('FN-52', 'start_poll', 'uuid, uuid, text, text[]', 'p_retro_id uuid, p_poll_id uuid, p_question text, p_options text[]', 'jsonb', 'definer', true,
       ARRAY['hold_moderated_retro', '>= 20', 'unique_violation'], true, true, '079'),
    ('FN-53', 'close_poll', 'uuid', 'p_poll_id uuid', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', 'hold_moderated_retro', 'finish_poll'], true, true, '079'),
    ('FN-54', 'answer_poll', 'uuid, integer', 'p_poll_id uuid, p_choice integer', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', 'for share', 'p.closed_at is null', 'still_takes_part', 'between 1 and v_options', 'on conflict', 'expires_at = excluded.expires_at', 'a.expires_at <= clock_timestamp()'], true, true, '079'),
    ('FN-55', 'finish_poll', 'uuid', 'p_poll_id uuid', 'void', 'definer', true,
       ARRAY['for update', 'a.expires_at > clock_timestamp()', 'takes_part_in_retro', 'v_answered >= 3', 'delete from public.retro_poll_answers'], false, false, '079'),
    ('FN-56', 'hold_moderated_retro', 'uuid', 'p_retro_id uuid', 'void', 'definer', true,
       ARRAY['coalesce(r.moderator_id, r.created_by)', 'for share', 'is distinct from auth.uid()', 'still_takes_part', 'archived_at is null'], false, false, '079'),
    ('FN-57', 'close_polls_with_retro', '', '', 'trigger', 'definer', true,
       ARRAY['finish_poll', 'new.phase = ''summary''', 'new.archived_at is not null', 'exception when others'], false, false, '079'),
    ('FN-58', 'poll_options_are_valid', 'text[]', 'p_options text[]', 'boolean', 'invoker', true,
       ARRAY['between 2 and 6', 'between 1 and 80', 'count(distinct lower(o))'], false, false, '079'),
    ('FN-59', 'board_cards_themed', 'uuid', 'p_retro_id uuid',
       'TABLE(id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid, author_id uuid, author_revealed boolean, created_at timestamp with time zone, theme text)', 'definer', true,
       ARRAY['case when b.content <> '''' then c.theme end', 'from public.board_cards(p_retro_id) b'], true, true, '077'),
    ('FN-60', 'playful_state', 'uuid, text[], uuid[]', 'p_retro_id uuid, p_parts text[], p_card_ids uuid[]', 'jsonb', 'definer', true,
       ARRAY['if not public.may_see_retro(p_retro_id) then', 'public.retro_mood(p_retro_id)', 'public.polls_of_retro(p_retro_id)', 'public.card_reactions(p_retro_id, p_card_ids)', 'public.team_recap(p_retro_id)'], true, true, '090 (replaces 080 and 083)'),
    ('FN-61', 'playful_offers', '', '', 'text[]', 'invoker', true, ARRAY['to_regprocedure(x.needs) is not null', 'public.volunteer_for_action(uuid)', 'public.team_recap(uuid)'], true, true, '090 (replaces 080 and 086)'),
    ('FN-62', 'delete_expired_moods', '', '', 'bigint', 'definer', true, ARRAY['m.expires_at <= now()', 'skip locked', 'delete from public.retro_moods'], false, false, '076'),
    ('FN-63', 'delete_expired_poll_answers', '', '', 'bigint', 'definer', true, ARRAY['a.expires_at <= now()', 'skip locked', 'delete from public.retro_poll_answers'], false, false, '079'),
    -- Closed retros are only looked at. The guard has to be definer: people cannot lock a retro.
    ('FN-64', 'guard_new_participant', '', '', 'trigger', 'definer', true,
       ARRAY['auth.uid() is null', 'r.phase = ''summary'' or r.archived_at is not null', 'team_members', 'for share of r', 'return null'], false, false, '083'),
    ('FN-65', 'may_see_retro', 'uuid', 'p_retro_id uuid', 'boolean', 'definer', true,
       ARRAY['takes_part_in_retro(p_retro_id, auth.uid())', 'm.user_id = auth.uid() and (r.phase = ''summary'' or r.archived_at is not null)'], false, false, '083'),
    -- 086 to 088. What a card shows besides its text, the secret of the votes, and who takes an action.
    ('FN-91', 'board_cards_styled', 'uuid', 'p_retro_id uuid',
       'TABLE(id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid, author_id uuid, author_revealed boolean, created_at timestamp with time zone, theme text, effect text, sticker text, kind text, same_here integer, same_rev bigint, same_mine boolean, shown_author uuid)', 'definer', true,
       ARRAY['case when b.content <> '''' then c.theme end', 'case when b.content <> '''' then c.effect end', 'case when b.content <> '''' then c.sticker end', 'case when b.content <> '''' then c.kind end', 'from public.board_cards(p_retro_id) b'], true, true, '086'),
    ('FN-92', 'save_card', 'uuid, text, text, text, text, text', 'p_card_id uuid, p_content text, p_theme text, p_effect text, p_sticker text, p_kind text', 'jsonb', 'definer', true,
       ARRAY['c.author_id = auth.uid()', 'takes_part_in_retro', 'r.phase = ''write'' into v_writing', '''review'', ''write'', ''group''', 'archived_at is null', 'for share', 'still_takes_part', 'when v_writing then coalesce(p_effect', 'when v_writing then coalesce(p_sticker', 'when v_writing then coalesce(p_kind'], true, true, '086'),
    ('FN-93', 'set_same_here', 'uuid, boolean', 'p_card_id uuid, p_on boolean', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', 'r.phase = ''discuss'' and r.archived_at is null', 'for share', 'still_takes_part', 'pg_advisory_xact_lock', 'on conflict do nothing'], true, true, '086'),
    ('FN-94', 'publish_same_here', 'uuid', 'p_retro_id uuid', 'integer', 'definer', true,
       ARRAY['takes_part_in_retro', 'pg_advisory_xact_lock', 'c.same_here <> x.total'], true, true, '086'),
    ('FN-95', 'reveal_myself', 'uuid, timestamp with time zone', 'p_card_id uuid, p_visit timestamp with time zone', 'uuid', 'definer', true,
       ARRAY['c.author_id = auth.uid()', 'takes_part_in_retro', 'r.phase = ''discuss'' and r.phase_started_at = p_visit and r.archived_at is null', 'for share', 'v_topic is distinct from p_card_id', 'still_takes_part'], true, true, '086'),
    ('FN-96', 'take_shown_authors_off', '', '', 'trigger', 'definer', true, ARRAY['if old.phase = ''discuss'' and (new.phase, new.phase_started_at, new.archived_at) is distinct from', 'set shown_author = null where c.retro_id = new.id'], false, false, '086'),
    -- Used by a rule that applies to visitors too, like my_retro_ids().
    ('FN-97', 'my_counted_retro_ids', '', '', 'SETOF uuid', 'definer', true, ARRAY['public.my_retro_ids()', 'r.phase in (''discuss'', ''summary'')'], false, false, '087'),
    ('FN-98', 'first_topic', 'uuid', 'p_retro_id uuid', 'uuid', 'definer', true, ARRAY['order by t.votes desc, t.is_group desc, t.created_at, t.id'], false, false, '087'),
    ('FN-99', 'set_first_topic', '', '', 'trigger', 'definer', true, ARRAY['if old.phase = ''vote'' and new.phase = ''discuss'' then', 'new.current_discussion_card_id := public.first_topic(new.id)'], false, false, '087'),
    ('FN-100', 'volunteer_for_action', 'uuid', 'p_item_id uuid', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', '''discuss'', ''summary'') and r.archived_at is null', 'for share', 'still_takes_part', 'a.assigned_to_user_id is null and a.completed is not true and a.resolution is null'], true, true, '088'),
    -- 089 and 090. A step without numbers, one word each, and what people may read of the last retro.
    ('FN-101', 'build_reached', 'uuid, integer', 'p_retro_id uuid, p_cohort integer', 'smallint', 'definer', true, ARRAY['when x.people < 3 then 0', 'count(distinct c.author_id)'], false, false, '089'),
    ('FN-102', 'start_build', '', '', 'trigger', 'definer', true, ARRAY['on conflict (retro_id) do nothing', 'exception when others'], false, false, '089'),
    ('FN-103', 'keep_build', '', '', 'trigger', 'definer', true, ARRAY['b.stage < public.build_reached(b.retro_id, b.cohort)', 'exception when others'], false, false, '089'),
    ('FN-104', 'build_stage', 'uuid', 'p_retro_id uuid', 'smallint', 'definer', true, ARRAY['b.cohort >= 5 and r.phase = ''write'' and public.takes_part_in_retro(r.id, auth.uid())'], true, true, '089'),
    ('FN-105', 'count_words', 'uuid', 'p_retro_id uuid', 'jsonb', 'definer', true, ARRAY['s.expires_at > clock_timestamp()', 'takes_part_in_retro'], false, false, '090'),
    ('FN-106', 'write_words', '', '', 'trigger', 'definer', true, ARRAY['auth.uid() is not null', 'delete from public.retro_words', 'public.count_words(new.id)', 'else old.words end', 'exception when others'], false, false, '090'),
    ('FN-107', 'my_word', 'uuid', 'p_retro_id uuid', 'jsonb', 'definer', true, ARRAY['s.user_id = auth.uid()', 'public.may_see_retro(r.id)'], true, true, '090'),
    ('FN-108', 'choose_word', 'uuid, text', 'p_retro_id uuid, p_word text', 'jsonb', 'definer', true,
       ARRAY['takes_part_in_retro', 'r.phase = ''lobby'' and r.archived_at is null', 'for share', 'still_takes_part', 'pg_advisory_xact_lock', 'where s.expires_at <= clock_timestamp()'], true, true, '090'),
    ('FN-109', 'publish_words', 'uuid', 'p_retro_id uuid', 'boolean', 'definer', true, ARRAY['takes_part_in_retro', 'r.phase = ''lobby'' and r.archived_at is null', '<> public.count_words(r.id)'], true, true, '090'),
    ('FN-110', 'delete_expired_words', '', '', 'bigint', 'definer', true, ARRAY['s.expires_at <= now()', 'skip locked', 'delete from public.retro_words'], false, false, '090'),
    ('FN-111', 'team_recap', 'uuid', 'p_retro_id uuid', 'jsonb', 'definer', true,
       ARRAY['p.team_id = r.team_id', 'public.takes_part_in_retro(r.id, auth.uid())', 'p.phase = ''summary'' and p.archived_at is null', 'where public.may_see_retro(l.id)', 'when count(*) <= 2'], true, true, '090'),
    ('FN-112', 'recap_text', 'text', 'p_text text', 'text', 'invoker', true, ARRAY['length(x) > 120'], false, false, '090'),
    ('FN-113', 'build_step', 'retros', 'retros', 'smallint', 'invoker', true, ARRAY['public.build_stage($1.id)'], true, true, '089')
),

-- events: bit mask of pg_trigger.tgtype (4 INSERT, 8 DELETE, 16 UPDATE).
-- update_of: the exact UPDATE OF column list; NULL means "any column".
expected_triggers (id, nsp, tbl, tgname, fn_name, before, events, update_of, source) AS (
  VALUES
    ('TRG-01', 'public', 'retros', 'guard_moderator_id', 'guard_moderator_id', true, 16, 'moderator_id', '058'),
    ('TRG-02', 'public', 'retro_votes', 'enforce_vote_limit', 'check_vote_limit', true, 4, NULL, '034'),
    ('TRG-03', 'public', 'retro_cards', 'no_content_overwrite', 'prevent_card_content_overwrite', true, 16, NULL, '051'),
    ('TRG-04', 'public', 'retro_cards', 'no_unreveal', 'prevent_unrevealing_card', true, 16, NULL, '051'),
    ('TRG-05', 'public', 'team_members', 'trg_cleanup_retro_participants_on_leave', 'cleanup_retro_participants_on_leave', false, 8, NULL, '046'),
    ('TRG-06', 'auth', 'users', 'on_auth_user_created', 'handle_new_user', false, 4, NULL, '003 / 029'),
    ('TRG-08', 'public', 'action_items', 'guard_action_item_resolution', 'guard_action_item_resolution', true, 28, NULL, '062'),
    ('TRG-09', 'public', 'retros', 'guard_action_review', 'guard_action_review', true, 20, NULL, '062'),
    ('TRG-10', 'public', 'retros', 'guard_retro_changes', 'guard_retro_changes', true, 16, NULL, '068'),
    -- The name puts it before TRG-02, which counts under the lock this one takes.
    ('TRG-11', 'public', 'retro_votes', 'a_guard_votes', 'guard_votes', true, 12, NULL, '068'),
    ('TRG-12', 'public', 'retro_cards', 'protect_card_owner', 'protect_card_owner', true, 20, NULL, '069'),
    ('TRG-13', 'public', 'retros', 'guard_new_retro', 'guard_new_retro', true, 4, NULL, '074'),
    ('TRG-14', 'public', 'invite_links', 'guard_new_invite', 'guard_new_invite', true, 4, NULL, '074'),
    ('TRG-15', 'public', 'action_items', 'guard_action_items', 'guard_action_items', true, 28, NULL, '075'),
    ('TRG-16', 'public', 'retro_cards', 'protect_cards_by_phase', 'protect_cards_by_phase', true, 28, NULL, '075'),
    ('TRG-17', 'public', 'retro_groups', 'guard_groups', 'guard_groups', true, 28, NULL, '075'),
    ('TRG-18', 'public', 'retros', 'guard_retros_when_finished', 'guard_retros_when_finished', true, 16, NULL, '075'),
    ('TRG-19', 'public', 'retros', 'close_mood_check_in', 'close_mood_check_in', false, 16, 'phase', '076'),
    ('TRG-20', 'public', 'retros', 'close_polls_with_retro', 'close_polls_with_retro', false, 16, NULL, '079'),
    ('TRG-21', 'public', 'retro_participants', 'guard_new_participant', 'guard_new_participant', true, 4, NULL, '083'),
    ('TRG-31', 'public', 'retros', 'take_shown_authors_off', 'take_shown_authors_off', false, 16, NULL, '086'),
    ('TRG-32', 'public', 'retros', 'set_first_topic', 'set_first_topic', true, 16, NULL, '087'),
    ('TRG-33', 'public', 'retros', 'start_build', 'start_build', false, 16, 'phase', '089'),
    ('TRG-34', 'public', 'retro_cards', 'keep_build', 'keep_build', false, 4, NULL, '089'),
    ('TRG-35', 'public', 'retros', 'write_words', 'write_words', true, 20, NULL, '090')
),

-- Table privileges the application needs as "authenticated" (via PostgREST).
expected_table_privileges (tbl, privs) AS (
  VALUES
    ('users',              ARRAY['SELECT']), -- UPDATE of two columns: PRIV-31
    ('teams',              ARRAY['SELECT', 'INSERT', 'DELETE']),
    ('team_members',       ARRAY['SELECT', 'INSERT', 'DELETE']),
    ('retros',             ARRAY['SELECT', 'INSERT', 'UPDATE']),
    ('retro_participants', ARRAY['SELECT', 'INSERT']),
    ('retro_cards',        ARRAY['DELETE']), -- SELECT, INSERT and UPDATE of single columns: PRIV-30
    ('retro_groups',       ARRAY['SELECT', 'INSERT', 'UPDATE']),
    ('retro_votes',        ARRAY['SELECT', 'INSERT', 'DELETE']),
    ('action_items',       ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']),
    ('invite_links',       ARRAY['SELECT', 'INSERT']),
    ('retro_templates',    ARRAY['SELECT', 'INSERT', 'DELETE'])
),

-- Tables subscribed with postgres_changes in src/hooks/use-retro-realtime.ts.
expected_realtime (tbl) AS (
  VALUES ('retros'), ('retro_participants'), ('retro_cards'), ('retro_groups'),
         ('retro_votes'), ('action_items')
),

-- ---------------------------------------------------------------------------
-- Catalog facts
-- ---------------------------------------------------------------------------
tables AS (
  SELECT e.ord, e.tbl, e.source, r.oid, r.relkind, r.relrowsecurity, r.relreplident
  FROM expected_tables e
  LEFT JOIN rel r ON r.nspname = 'public' AND r.relname = e.tbl
),

columns AS (
  SELECT e.tbl, e.col, e.typ, e.nn,
         a.attnum IS NOT NULL AS present,
         format_type(a.atttypid, a.atttypmod) AS actual_type,
         a.attnotnull AS actual_nn
  FROM expected_columns e
  LEFT JOIN pub t ON t.tbl = e.tbl
  LEFT JOIN pg_attribute a
    ON a.attrelid = t.oid AND a.attname = e.col AND a.attnum > 0 AND NOT a.attisdropped
),

-- The best matching index per expected key, evaluated once.
keys AS (
  SELECT k.*, t.oid AS rel_oid, ix.*
  FROM expected_keys k
  LEFT JOIN pub t ON t.tbl = k.tbl
  LEFT JOIN LATERAL (
    SELECT i.indisvalid, i.indisready, i.indislive, i.indimmediate,
           (i.indisvalid AND i.indisready AND i.indislive
            AND (i.indimmediate OR NOT k.on_conflict)) AS operational
    FROM pg_index i
    WHERE i.indrelid = t.oid
      AND i.indisunique
      AND (i.indisprimary OR NOT k.primary_only)
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND i.indnkeyatts = cardinality(k.cols)
      AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
             FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, n)
             JOIN attnum a ON a.attrelid = i.indrelid AND a.attnum = u.attnum
            WHERE u.n <= i.indnkeyatts)
          = (SELECT array_agg(x ORDER BY x) FROM unnest(k.cols) x)
    ORDER BY 5 DESC, i.indisprimary DESC
    LIMIT 1
  ) ix ON true
),

fks AS (
  SELECT e.*, src.oid AS src_oid, dst.oid AS dst_oid,
         (SELECT count(*)
            FROM pg_constraint c
            JOIN attnum s ON s.attrelid = c.conrelid AND s.attname = e.col
            JOIN attnum t ON t.attrelid = c.confrelid AND t.attname = e.ref_col
           WHERE c.contype = 'f' AND c.conrelid = src.oid AND c.confrelid = dst.oid
             AND c.conkey = ARRAY[s.attnum] AND c.confkey = ARRAY[t.attnum]) AS matches,
         (SELECT string_agg(DISTINCT c.confdeltype::text, ',')
            FROM pg_constraint c
            JOIN attnum s ON s.attrelid = c.conrelid AND s.attname = e.col
           WHERE c.contype = 'f' AND c.conrelid = src.oid AND c.confrelid = dst.oid
             AND c.conkey = ARRAY[s.attnum]) AS delete_actions,
         (SELECT string_agg(DISTINCT CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                                       WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'd' THEN 'SET DEFAULT' END, ', ')
            FROM pg_constraint c
            JOIN attnum s ON s.attrelid = c.conrelid AND s.attname = e.col
           WHERE c.contype = 'f' AND c.conrelid = src.oid AND c.confrelid = dst.oid
             AND c.conkey = ARRAY[s.attnum]) AS delete_names
  FROM expected_fks e
  LEFT JOIN pub src ON src.tbl = e.tbl
  LEFT JOIN pub dst ON dst.tbl = e.ref_tbl
),

phase_checks AS (
  SELECT c.oid, pg_get_constraintdef(c.oid) AS def
  FROM pg_constraint c
  JOIN pub t ON t.oid = c.conrelid AND t.tbl = 'retros'
  JOIN attnum a ON a.attrelid = c.conrelid AND a.attname = 'phase'
  WHERE c.contype = 'c' AND a.attnum = ANY (c.conkey)
),

phase_values (val, ord) AS (
  VALUES ('lobby', 1), ('review', 2), ('write', 3), ('group', 4), ('vote', 5),
         ('discuss', 6), ('summary', 7)
),

auth_uid AS (
  SELECT oid FROM fn WHERE nspname = 'auth' AND proname = 'uid' AND argtypes = ''
),

policies AS (
  SELECT p.oid, c.relname AS tbl, p.polname, p.polcmd, p.polpermissive
  FROM pg_policy p
  JOIN pg_class c ON c.oid = p.polrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
),

-- What each policy expression references, as recorded by PostgreSQL in
-- pg_depend: tables, columns (refobjsubid > 0) and functions.
policy_refs AS (
  SELECT d.objid AS policy_oid,
         array_agg(DISTINCT r.relname::text) FILTER (WHERE d.refclassid = 'pg_class'::regclass AND r.nspname = 'public') AS tables,
         array_agg(DISTINCT r.relname || '.' || a.attname) FILTER (WHERE d.refclassid = 'pg_class'::regclass AND d.refobjsubid > 0) AS columns,
         bool_or(d.refclassid = 'pg_proc'::regclass AND d.refobjid = (SELECT oid FROM auth_uid)) AS uses_auth_uid
  FROM pg_depend d
  LEFT JOIN rel r ON d.refclassid = 'pg_class'::regclass AND r.oid = d.refobjid
  LEFT JOIN attnum a ON d.refclassid = 'pg_class'::regclass AND a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.classid = 'pg_policy'::regclass
  GROUP BY d.objid
),

-- Policies that ask one of the functions of migrations 064 and 070. "ok" means the
-- function still has the properties the policies rely on, since 074 also that an
-- entry counts only together with being in the team.
board_access AS (
  SELECT d.objid AS policy_oid, f.proname,
         f.prosecdef AND 'search_path=""' = ANY (f.proconfig) AND f.prosrc ILIKE '%auth.uid()%'
           AND f.prosrc ILIKE CASE f.proname WHEN 'my_team_retro_ids' THEN '%team_members%'
             WHEN 'my_open_retro_ids' THEN '%retro_participants%r.team_id IS NULL AND r.phase IN (''group'', ''vote'', ''discuss'', ''summary'')%team_members%r.phase IN (''group'', ''vote'', ''discuss'', ''summary'')%'
             WHEN 'my_retro_ids' THEN '%retro_participants%r.team_id IS NULL%team_members%UNION%tm.user_id = (SELECT auth.uid()) AND (r.phase = ''summary'' OR r.archived_at IS NOT NULL)%'
             ELSE '%retro_participants%r.team_id IS NULL%team_members%' END AS ok
  FROM pg_depend d
  JOIN pg_proc f ON f.oid = d.refobjid
  JOIN pg_namespace n ON n.oid = f.pronamespace
  WHERE d.classid = 'pg_policy'::regclass AND d.refclassid = 'pg_proc'::regclass AND n.nspname = 'public'
    AND f.proname IN ('my_retro_ids', 'my_participant_ids', 'my_team_retro_ids', 'my_open_retro_ids')
),

functions AS (
  SELECT e.*, p.oid,
         replace(pg_get_function_identity_arguments(p.oid), 'public.', '') AS actual_args,
         pg_get_function_result(p.oid) AS actual_result,
         CASE WHEN p.prosecdef THEN 'definer' WHEN p.oid IS NOT NULL THEN 'invoker' END AS actual_security,
         -- Fixed to public, or empty (every name in the body is then qualified).
         coalesce(p.proconfig && ARRAY['search_path=public', 'search_path=""'], false) AS has_search_path,
         (SELECT c FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS actual_search_path,
         (SELECT count(*) FROM unnest(e.fingerprint) m WHERE p.prosrc ILIKE '%' || m || '%') AS fingerprint_found,
         (SELECT count(*) FROM fn o WHERE o.nspname = 'public' AND o.proname = e.name) AS overloads,
         has_function_privilege((SELECT authenticated_oid FROM roles), p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege((SELECT anon_oid FROM roles), p.oid, 'EXECUTE') AS anon_exec
  FROM expected_functions e
  LEFT JOIN fn f ON f.nspname = 'public' AND f.proname = e.name AND f.argtypes = e.argtypes
  LEFT JOIN pg_proc p ON p.oid = f.oid
),

triggers AS (
  SELECT e.*, r.oid AS rel_oid, t.tgtype, t.tgenabled, t.tgqual IS NOT NULL AS conditional,
         t.tgfoid = ef.oid AS expected_function,
         fn_actual.nspname || '.' || fn_actual.proname || '(' || fn_actual.argtypes || ')' AS actual_function,
         (SELECT array_agg(a.attname::text ORDER BY a.attname)
            FROM unnest(t.tgattr::int2[]) u(attnum)
            JOIN attnum a ON a.attrelid = t.tgrelid AND a.attnum = u.attnum) AS actual_update_of,
         CASE t.tgenabled WHEN 'O' THEN 'enabled' WHEN 'A' THEN 'enabled always'
                          WHEN 'R' THEN 'replica only' WHEN 'D' THEN 'disabled' END AS mode
  FROM expected_triggers e
  LEFT JOIN rel r ON r.nspname = e.nsp AND r.relname = e.tbl
  LEFT JOIN pg_trigger t ON t.tgrelid = r.oid AND t.tgname = e.tgname AND NOT t.tgisinternal
  LEFT JOIN fn ef ON ef.nspname = 'public' AND ef.proname = e.fn_name AND ef.argtypes = ''
  LEFT JOIN fn fn_actual ON fn_actual.oid = t.tgfoid
),

publication AS (
  SELECT p.oid, p.puballtables, p.pubinsert, p.pubupdate, p.pubdelete
  FROM pg_publication p
  WHERE p.pubname = 'supabase_realtime'
),

-- Whether a configuration table can be read reliably by the current role:
-- the table exists, the role has USAGE on its schema and SELECT on the needed
-- columns, and row level security cannot hide rows from it.
config_tables (key, nsp, tbl, cols) AS (
  VALUES ('buckets', 'storage', 'buckets', ARRAY['id', 'public']),
         ('history', 'supabase_migrations', 'schema_migrations', ARRAY['version']),
         ('jobs', 'cron', 'job', ARRAY['jobname', 'schedule', 'command', 'active'])
),

config_access AS (
  SELECT ct.key, r.oid,
         CASE
           WHEN r.oid IS NULL THEN 'table not found'
           WHEN NOT has_schema_privilege(r.nsp_oid, 'USAGE') THEN 'no USAGE on schema ' || ct.nsp
           WHEN EXISTS (SELECT 1 FROM unnest(ct.cols) c
                         WHERE NOT EXISTS (SELECT 1 FROM attnum a WHERE a.attrelid = r.oid AND a.attname = c))
             THEN 'expected columns missing'
           WHEN EXISTS (SELECT 1 FROM unnest(ct.cols) c JOIN attnum a ON a.attrelid = r.oid AND a.attname = c
                         WHERE NOT has_column_privilege(r.oid, a.attnum, 'SELECT'))
             THEN 'no SELECT privilege'
           WHEN r.relrowsecurity
                AND NOT coalesce((SELECT rolsuper OR rolbypassrls FROM me), false)
                AND (r.relforcerowsecurity OR NOT pg_has_role(r.relowner, 'USAGE'))
             THEN 'row level security may hide rows from ' || current_user
         END AS blocked_reason
  FROM config_tables ct
  LEFT JOIN rel r ON r.nspname = ct.nsp AND r.relname = ct.tbl
),

-- Configuration rows, read only when config_access found no obstacle.
dynamic AS (
  SELECT
    (SELECT blocked_reason FROM config_access WHERE key = 'buckets') AS buckets_blocked,
    CASE WHEN (SELECT oid IS NOT NULL AND blocked_reason IS NULL FROM config_access WHERE key = 'buckets') THEN
      (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM storage.buckets WHERE id = ''avatars'' AND public',
        false, true, '')))[1]::text
    END AS avatars_public_bucket,
    (SELECT blocked_reason FROM config_access WHERE key = 'history') AS history_blocked,
    CASE WHEN (SELECT oid IS NOT NULL AND blocked_reason IS NULL FROM config_access WHERE key = 'history') THEN
      query_to_xml(
        'SELECT count(*) AS total,
                count(DISTINCT substring(version FROM ''^0*(5[6-9]|6[0-2])(_|$)'')) AS recent
           FROM supabase_migrations.schema_migrations',
        false, true, '')
    END AS history,
    (SELECT oid IS NOT NULL FROM config_access WHERE key = 'jobs') AS has_jobs,
    CASE WHEN (SELECT oid IS NOT NULL AND blocked_reason IS NULL FROM config_access WHERE key = 'jobs') THEN
      (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM cron.job WHERE active AND schedule = ''0 * * * *'' AND (jobname, command) IN (
           (''delete-expired-moods'', ''SELECT public.delete_expired_moods()''),
           (''delete-expired-poll-answers'', ''SELECT public.delete_expired_poll_answers()''),
           (''delete-expired-words'', ''SELECT public.delete_expired_words()''))',
        false, true, '')))[1]::text
    END AS retention_jobs
),

-- ---------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------
checks (check_id, category, check_name, requirement, status, expected, actual, recommendation) AS (

  -- Environment ---------------------------------------------------------------
  SELECT 'ENV-01', 'environment', 'Supabase API roles exist', 'required',
    CASE WHEN r.authenticated_oid IS NOT NULL AND r.anon_oid IS NOT NULL THEN 'PASS' ELSE 'FAIL' END,
    'roles anon and authenticated',
    concat_ws(', ',
      CASE WHEN r.authenticated_oid IS NULL THEN 'authenticated missing' END,
      CASE WHEN r.anon_oid IS NULL THEN 'anon missing' END,
      CASE WHEN r.authenticated_oid IS NOT NULL AND r.anon_oid IS NOT NULL THEN 'both present' END),
    'Run this script against a Supabase database. Privilege checks are UNKNOWN without these roles.'
  FROM roles r

  UNION ALL
  SELECT 'ENV-02', 'environment', 'auth.uid() and auth.users are available', 'required',
    CASE WHEN EXISTS (SELECT 1 FROM auth_uid)
          AND EXISTS (SELECT 1 FROM rel WHERE nspname = 'auth' AND relname = 'users') THEN 'PASS' ELSE 'FAIL' END,
    'function auth.uid() and table auth.users',
    concat_ws(', ',
      CASE WHEN EXISTS (SELECT 1 FROM auth_uid) THEN 'auth.uid() present' ELSE 'auth.uid() missing' END,
      CASE WHEN EXISTS (SELECT 1 FROM rel WHERE nspname = 'auth' AND relname = 'users')
           THEN 'auth.users present' ELSE 'auth.users missing' END),
    'Policies and functions depend on Supabase Auth. Check that this is the right database.'

  UNION ALL
  SELECT 'ENV-03', 'environment', 'uuid-ossp extension is installed', 'required',
    CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'uuid-ossp') THEN 'PASS' ELSE 'FAIL' END,
    'extension uuid-ossp (id defaults use uuid_generate_v4())',
    CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'uuid-ossp') THEN 'installed' ELSE 'not installed' END,
    'Required by 001 / 029. Enable it through the Supabase dashboard.'

  UNION ALL
  SELECT 'ENV-04', 'environment', 'PostgreSQL version', 'required',
    CASE WHEN current_setting('server_version_num')::int >= 150000 THEN 'PASS' ELSE 'WARN' END,
    'PostgreSQL 15 or later',
    'server_version_num ' || current_setting('server_version_num'),
    'The migrations were written for Supabase on PostgreSQL 15+.'

  -- Tables --------------------------------------------------------------------
  UNION ALL
  SELECT 'TBL-' || lpad(t.ord::text, 2, '0'), 'tables', 'Table public.' || t.tbl, 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL' WHEN t.relkind NOT IN ('r', 'p') THEN 'FAIL' ELSE 'PASS' END,
    'ordinary table (migration ' || t.source || ')',
    CASE WHEN t.oid IS NULL THEN 'missing'
         WHEN t.relkind NOT IN ('r', 'p') THEN 'exists with relkind ' || t.relkind::text
         ELSE 'present' END,
    CASE WHEN t.oid IS NULL
         THEN 'Created by migration ' || t.source || '. See docs/database-readiness.md, section 7, before applying anything.'
         ELSE '' END
  FROM tables t

  -- Columns -------------------------------------------------------------------
  UNION ALL
  SELECT 'COL-' || lpad(t.ord::text, 2, '0'), 'columns', 'Columns of public.' || c.tbl, 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL'
         WHEN bool_or(NOT c.present) OR bool_or(c.present AND c.actual_type <> c.typ) THEN 'FAIL'
         WHEN bool_or(c.present AND c.nn AND NOT c.actual_nn) THEN 'WARN'
         ELSE 'PASS' END,
    count(*) || ' columns with expected types',
    CASE WHEN t.oid IS NULL THEN 'table missing'
         ELSE coalesce(nullif(concat_ws('; ',
           'missing: ' || string_agg(c.col, ', ' ORDER BY c.col) FILTER (WHERE NOT c.present),
           'type differs: ' || string_agg(c.col || ' is ' || c.actual_type || ', expected ' || c.typ, ', ' ORDER BY c.col)
             FILTER (WHERE c.present AND c.actual_type <> c.typ),
           'nullable, expected NOT NULL: ' || string_agg(c.col, ', ' ORDER BY c.col)
             FILTER (WHERE c.present AND c.nn AND NOT c.actual_nn)), ''),
           'all ' || count(*) || ' present and matching') END,
    CASE WHEN t.oid IS NULL OR bool_or(NOT c.present) OR bool_or(c.present AND c.actual_type <> c.typ)
         THEN 'Find the migration that adds the column (032, 033, 038, 039, 049, 050, 058, 059) and follow docs/database-readiness.md, section 7.'
         WHEN bool_or(c.present AND c.nn AND NOT c.actual_nn)
         THEN 'Review: the migrations create this column as NOT NULL.'
         ELSE '' END
  FROM columns c
  JOIN tables t ON t.tbl = c.tbl
  GROUP BY t.ord, c.tbl, t.oid

  -- Keys ----------------------------------------------------------------------
  UNION ALL
  SELECT k.id, 'keys', k.name, 'required',
    CASE WHEN k.rel_oid IS NULL THEN 'FAIL'
         WHEN k.operational IS NULL THEN 'FAIL'
         WHEN NOT k.operational THEN 'FAIL'
         ELSE 'PASS' END,
    CASE WHEN k.primary_only THEN 'primary key' ELSE 'unique index' END
      || ' on (' || array_to_string(k.cols, ', ') || '): non-partial, valid, ready, live'
      || CASE WHEN k.on_conflict THEN ', not deferrable' ELSE '' END,
    CASE WHEN k.rel_oid IS NULL THEN 'table missing'
         WHEN k.operational IS NULL THEN 'no matching non-partial unique index'
         ELSE concat_ws(', ',
                CASE WHEN k.indisvalid THEN 'valid' ELSE 'NOT VALID' END,
                CASE WHEN k.indisready THEN 'ready' ELSE 'NOT READY' END,
                CASE WHEN k.indislive THEN 'live' ELSE 'BEING DROPPED' END,
                CASE WHEN k.indimmediate THEN 'immediate' ELSE 'DEFERRABLE' END) END,
    CASE WHEN k.operational THEN ''
         WHEN k.on_conflict AND k.indimmediate IS FALSE
         THEN 'Used by ' || k.used_by || '. PostgreSQL rejects deferrable constraints as ON CONFLICT arbiters, so these statements fail.'
         WHEN k.operational IS NOT NULL
         THEN 'Used by ' || k.used_by || '. An index that is not valid or not ready is ignored as an arbiter and may not enforce uniqueness; rebuild it in a reviewed change.'
         ELSE 'Used by ' || k.used_by || '. Without it those statements fail.' END
  FROM keys k

  -- Foreign keys ----------------------------------------------------------------
  UNION ALL
  SELECT f.id, 'foreign_keys', f.tbl || '.' || f.col || ' -> ' || f.ref_tbl || '.' || f.ref_col, 'required',
    CASE WHEN f.matches = 0 THEN 'FAIL'
         -- Deleting a card must not delete what was decided about its actions.
         WHEN f.id IN ('FK-16', 'FK-29', 'FK-30') AND f.delete_actions IS DISTINCT FROM 'n' THEN 'FAIL'
         -- Deleting a team must not delete its retros. NO ACTION refuses it as well.
         WHEN f.id = 'FK-04' AND (f.delete_actions IS NULL OR f.delete_actions NOT IN ('r', 'a')) THEN 'FAIL'
         WHEN f.on_delete IS NOT NULL AND f.delete_actions IS DISTINCT FROM f.on_delete THEN 'WARN'
         WHEN f.matches > 1 THEN 'WARN'
         ELSE 'PASS' END,
    'foreign key' || CASE f.on_delete WHEN 'c' THEN ' ON DELETE CASCADE' WHEN 'n' THEN ' ON DELETE SET NULL' WHEN 'r' THEN ' ON DELETE RESTRICT' ELSE '' END
      || ' (migration ' || f.source || ')',
    CASE WHEN f.matches = 0 THEN 'missing'
         ELSE f.matches || ' matching constraint(s); on delete: ' || f.delete_names END,
    CASE WHEN f.matches = 0 THEN 'Created by migration ' || f.source || '. See docs/database-readiness.md, section 7.'
         WHEN f.matches > 1 THEN 'Duplicate foreign keys on the same column. Review before removing one.'
         WHEN f.id = 'FK-04' AND f.delete_actions = 'c'
         THEN 'Deleting a team deletes all its retros, with every card, vote and action. Apply migration 081.'
         WHEN f.on_delete IS NOT NULL AND f.delete_actions IS DISTINCT FROM f.on_delete
         THEN 'Delete behaviour differs from the migrations. Review.'
         ELSE '' END
  FROM fks f

  UNION ALL
  SELECT 'FK-24', 'foreign_keys', 'Constraint name action_items_assigned_to_user_id_fkey', 'required',
    CASE WHEN EXISTS (
      SELECT 1 FROM fks f
      JOIN pg_constraint c ON c.conrelid = f.src_oid AND c.confrelid = f.dst_oid
      JOIN attnum s ON s.attrelid = c.conrelid AND s.attname = f.col
      WHERE f.id = 'FK-17' AND c.contype = 'f' AND c.conname = 'action_items_assigned_to_user_id_fkey'
        AND c.conkey = ARRAY[s.attnum]) THEN 'PASS' ELSE 'FAIL' END,
    'foreign key named action_items_assigned_to_user_id_fkey on assigned_to_user_id',
    CASE WHEN EXISTS (SELECT 1 FROM pg_constraint c JOIN pub t ON t.oid = c.conrelid AND t.tbl = 'action_items'
                       WHERE c.conname = 'action_items_assigned_to_user_id_fkey')
         THEN 'found' ELSE 'not found' END,
    'actions/retro.ts embeds users!action_items_assigned_to_user_id_fkey by name; with another name that query fails.'

  UNION ALL
  SELECT e.id, 'foreign_keys', 'Unambiguous PostgREST embed ' || e.a || ' <-> ' || e.b, 'required',
    CASE WHEN ta.oid IS NULL OR tb.oid IS NULL THEN 'FAIL'
         WHEN n.cnt = 1 THEN 'PASS'
         WHEN n.cnt = 0 THEN 'FAIL'
         ELSE 'WARN' END,
    'exactly one foreign key between the tables',
    n.cnt || ' foreign key(s)',
    CASE WHEN n.cnt = 1 THEN ''
         ELSE 'Used as ' || e.usage || '. PostgREST needs exactly one relationship to embed without a hint.' END
  FROM (VALUES
    ('FK-25', 'retro_participants', 'users', 'retro_participants.select(''*, users(*)'')'),
    ('FK-26', 'action_items', 'retro_cards', 'action_items.select(''..., retro_cards(content)'')'),
    ('FK-27', 'invite_links', 'teams', 'invite_links.select(''*, teams(name)'')'),
    ('FK-28', 'team_members', 'teams', 'teams.select(''*, team_members(count)'')')
  ) AS e (id, a, b, usage)
  LEFT JOIN pub ta ON ta.tbl = e.a
  LEFT JOIN pub tb ON tb.tbl = e.b
  CROSS JOIN LATERAL (
    SELECT count(*) AS cnt FROM pg_constraint c
    WHERE c.contype = 'f'
      AND ((c.conrelid = ta.oid AND c.confrelid = tb.oid) OR (c.conrelid = tb.oid AND c.confrelid = ta.oid))
  ) n

  -- Check constraints and the review phase ------------------------------------
  UNION ALL
  SELECT 'CHK-01', 'review_phase', 'retros.phase allows every application phase (heuristic)', 'required',
    CASE WHEN NOT EXISTS (SELECT 1 FROM pub WHERE tbl = 'retros') THEN 'FAIL'
         WHEN NOT EXISTS (SELECT 1 FROM phase_checks) THEN 'WARN'
         WHEN EXISTS (SELECT 1 FROM phase_checks pc, phase_values v
                       WHERE pc.def NOT LIKE '%''' || v.val || '''%') THEN 'FAIL'
         ELSE 'PASS' END,
    'every CHECK on retros.phase lists lobby, review, write, group, vote, discuss, summary (057); compared as text',
    (SELECT count(*) FROM phase_checks) || ' check constraint(s) on phase'
      || coalesce('; values not listed by at least one: ' ||
           (SELECT string_agg(DISTINCT v.val, ', ') FROM phase_checks pc, phase_values v
             WHERE pc.def NOT LIKE '%''' || v.val || '''%'), ''),
    CASE WHEN EXISTS (SELECT 1 FROM phase_checks pc WHERE pc.def NOT LIKE '%''review''%')
         THEN 'A constraint does not list ''review''. If so, moving to the review phase fails with a check violation. Compare with migration 057.'
         WHEN NOT EXISTS (SELECT 1 FROM phase_checks)
         THEN 'No constraint limits retros.phase. Invalid phases are not rejected.'
         ELSE '' END

  UNION ALL
  SELECT 'CHK-02', 'review_phase', 'retros.phase defaults to lobby', 'informational',
    CASE WHEN NOT EXISTS (SELECT 1 FROM pub WHERE tbl = 'retros') THEN 'UNKNOWN'
         WHEN d.def LIKE '''lobby''%' THEN 'PASS' ELSE 'WARN' END,
    'DEFAULT ''lobby''',
    CASE WHEN NOT EXISTS (SELECT 1 FROM pub WHERE tbl = 'retros') THEN 'table missing'
         ELSE coalesce('default ' || d.def, 'no default') END,
    'The application always sets the phase on insert.'
  FROM (SELECT (SELECT pg_get_expr(ad.adbin, ad.adrelid)
                  FROM pg_attrdef ad
                  JOIN pub t ON t.oid = ad.adrelid AND t.tbl = 'retros'
                  JOIN attnum a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
                 WHERE a.attname = 'phase') AS def) d

  UNION ALL
  SELECT 'CHK-03', 'constraints', 'team_members.role allows owner and member (heuristic)', 'required',
    CASE WHEN NOT EXISTS (SELECT 1 FROM pub WHERE tbl = 'team_members') THEN 'FAIL'
         WHEN rc.n = 0 THEN 'WARN'
         WHEN rc.bad > 0 THEN 'FAIL'
         ELSE 'PASS' END,
    'CHECK (role IN (''owner'', ''member'')); compared as text',
    rc.n || ' check constraint(s) on role' || CASE WHEN rc.bad > 0 THEN ', ' || rc.bad || ' not listing owner or member' ELSE '' END,
    CASE WHEN rc.bad > 0 THEN 'Creating a team inserts role = ''owner''. Check whether this constraint rejects it.'
         WHEN rc.n = 0 THEN 'No constraint limits the role. Invalid roles are not rejected.'
         ELSE '' END
  FROM (SELECT count(*) AS n,
               count(*) FILTER (WHERE pg_get_constraintdef(c.oid) NOT LIKE '%''owner''%'
                                   OR pg_get_constraintdef(c.oid) NOT LIKE '%''member''%') AS bad
          FROM pg_constraint c
          JOIN pub t ON t.oid = c.conrelid AND t.tbl = 'team_members'
          JOIN attnum a ON a.attrelid = c.conrelid AND a.attname = 'role'
         WHERE c.contype = 'c' AND a.attnum = ANY (c.conkey)) rc

  -- Action item carryover -------------------------------------------------------
  UNION ALL
  SELECT 'CAR-01', 'carryover', 'Carryover column, foreign key and lookup index', 'required',
    CASE WHEN NOT col.present THEN 'FAIL'
         WHEN f.matches = 0 THEN 'FAIL'
         WHEN NOT idx.usable THEN 'WARN'
         ELSE 'PASS' END,
    'action_items.carried_over_from uuid -> action_items.id ON DELETE SET NULL (049); an index leading with it that is valid, ready and live',
    concat_ws('; ',
      'column ' || CASE WHEN col.present THEN 'present' ELSE 'missing' END,
      'foreign key ' || CASE WHEN f.matches > 0 THEN 'present' ELSE 'missing' END,
      'index ' || CASE WHEN idx.usable THEN 'usable'
                       WHEN idx.found THEN 'present but not valid, ready and live'
                       ELSE 'missing' END),
    CASE WHEN NOT col.present OR f.matches = 0 THEN 'Created by migration 049; carrying an action item over fails without it. See docs/database-readiness.md, section 7.'
         WHEN NOT idx.usable THEN 'Lookups of carried items work but cannot use the index. Rebuild it in a reviewed change.'
         ELSE '' END
  FROM (SELECT bool_or(present) AS present FROM columns WHERE tbl = 'action_items' AND col = 'carried_over_from') col,
       (SELECT matches FROM fks WHERE id = 'FK-19') f,
       (SELECT count(*) > 0 AS found,
               coalesce(bool_or(i.indisvalid AND i.indisready AND i.indislive), false) AS usable
          FROM pg_index i
          JOIN pub t ON t.oid = i.indrelid AND t.tbl = 'action_items'
          JOIN attnum a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
         WHERE a.attname = 'carried_over_from') idx

  UNION ALL
  SELECT 'CAR-02', 'carryover', 'At most one successor per action item', 'required',
    CASE WHEN x.found THEN 'PASS' ELSE 'FAIL' END,
    'valid unique index on action_items (carried_over_from), for all rows or where it is not null (061)',
    CASE WHEN x.found THEN 'present' ELSE 'missing' END,
    CASE WHEN x.found THEN ''
         ELSE 'Created by migration 061. Run 994_action_item_review_preflight.sql first: duplicates block it. See docs/database-readiness.md, section 10.' END
  FROM (SELECT count(*) > 0 AS found
          FROM pg_index i
          JOIN pub t ON t.oid = i.indrelid AND t.tbl = 'action_items'
          JOIN attnum a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
         WHERE a.attname = 'carried_over_from' AND i.indnkeyatts = 1
           AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
           AND (i.indpred IS NULL
             OR pg_get_expr(i.indpred, i.indrelid) = '(carried_over_from IS NOT NULL)')) x

  UNION ALL
  SELECT 'CAR-03', 'carryover', 'Constraints on action_items.resolution', 'required',
    CASE WHEN count(c.oid) FILTER (WHERE c.def = e.def) < 2 THEN 'FAIL'
         WHEN NOT bool_and(c.convalidated) THEN 'WARN'
         ELSE 'PASS' END,
    'action_items_resolution_check and action_items_resolution_matches_completed exactly as in migration 059, validated',
    string_agg(e.name || ': ' || CASE WHEN c.oid IS NULL THEN 'missing'
                                      WHEN c.def <> e.def THEN 'DIFFERENT: ' || c.def
                                      WHEN NOT c.convalidated THEN 'not validated'
                                      ELSE 'matches' END, '; ' ORDER BY e.name),
    CASE WHEN count(c.oid) < 2 THEN 'Created by migration 059. See docs/database-readiness.md, section 10.'
         WHEN bool_or(c.def <> e.def) THEN 'A constraint with this name checks something else, so outcomes that contradict each other may be stored. Find out who changed it.'
         WHEN NOT bool_and(c.convalidated) THEN 'New rows are checked, existing ones were not. Look for violations, then VALIDATE CONSTRAINT in a reviewed change.'
         ELSE '' END
  FROM (VALUES
    ('action_items_resolution_check',
     'CHECK ((resolution = ANY (ARRAY[''done''::text, ''carried''::text, ''dropped''::text])))'),
    ('action_items_resolution_matches_completed',
     'CHECK (((resolution IS NULL) OR (COALESCE(completed, false) = (resolution = ''done''::text))))')
  ) AS e (name, def)
  LEFT JOIN (SELECT c.oid, c.conname, c.convalidated,
                    replace(pg_get_constraintdef(c.oid), ' NOT VALID', '') AS def
               FROM pg_constraint c
               JOIN pub t ON t.oid = c.conrelid AND t.tbl = 'action_items'
              WHERE c.contype = 'c') c ON c.conname = e.name

  UNION ALL
  SELECT 'CAR-04', 'carryover', 'Action item reviews are not paused', 'required',
    CASE WHEN x.n = 0 THEN 'PASS' ELSE 'WARN' END,
    'no trigger action_review_paused',
    CASE WHEN x.n = 0 THEN 'not paused' ELSE 'paused on ' || x.n || ' of 2 tables' END,
    CASE WHEN x.n = 0 THEN ''
         ELSE 'Expected during a rollout or after a rollback. End it with supabase/operations/resume_action_review.sql once the right application is live.' END
  FROM (SELECT count(*) AS n
          FROM pg_trigger tg JOIN pub t ON t.oid = tg.tgrelid AND t.tbl IN ('action_items', 'retros')
         WHERE tg.tgname = 'action_review_paused') x

  -- Moderator ---------------------------------------------------------------------
  UNION ALL
  SELECT 'MOD-01', 'moderator', 'Moderator column on retros', 'required',
    CASE WHEN NOT col.present THEN 'FAIL' WHEN f.matches = 0 THEN 'FAIL'
         WHEN f.delete_actions IS DISTINCT FROM 'n' THEN 'WARN' ELSE 'PASS' END,
    'retros.moderator_id uuid -> users.id ON DELETE SET NULL (039)',
    concat_ws('; ',
      'column ' || CASE WHEN col.present THEN 'present' ELSE 'missing' END,
      'foreign key ' || CASE WHEN f.matches > 0 THEN 'present' ELSE 'missing' END),
    CASE WHEN NOT col.present OR f.matches = 0 THEN 'Created by migration 039. See docs/database-readiness.md, section 7.' ELSE '' END
  FROM (SELECT bool_or(present) AS present FROM columns WHERE tbl = 'retros' AND col = 'moderator_id') col,
       (SELECT matches, delete_actions FROM fks WHERE id = 'FK-06') f

  -- retro_presence ----------------------------------------------------------------
  UNION ALL
  SELECT CASE t.tbl WHEN 'retro_presence' THEN 'PRS-01' WHEN 'team_departures' THEN 'PRS-02' ELSE 'PRS-' || t.ord END, 'presence', t.tbl || ' is closed to direct access', 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL'
         WHEN r.authenticated_oid IS NULL OR r.anon_oid IS NULL THEN 'UNKNOWN'
         WHEN p.auth_privs <> '' OR p.anon_privs <> '' THEN 'WARN'
         ELSE 'PASS' END,
    'no table privileges for anon and authenticated; access only through the functions of migration ' || t.source,
    CASE WHEN t.oid IS NULL THEN 'table missing'
         WHEN r.authenticated_oid IS NULL OR r.anon_oid IS NULL THEN 'roles missing'
         ELSE 'authenticated: ' || coalesce(nullif(p.auth_privs, ''), 'none')
           || '; anon: ' || coalesce(nullif(p.anon_privs, ''), 'none') END,
    CASE WHEN t.oid IS NULL THEN 'Created by migration ' || t.source || '; the functions that use it fail without it.'
         WHEN p.auth_privs <> '' OR p.anon_privs <> ''
         THEN 'Migration ' || t.source || ' revokes these privileges. RLS without policies still filters rows, but review the grant.'
         ELSE '' END
  FROM tables t
  CROSS JOIN roles r
  CROSS JOIN LATERAL (
    SELECT concat_ws(',',
             CASE WHEN has_table_privilege(r.authenticated_oid, t.oid, 'SELECT') THEN 'SELECT' END,
             CASE WHEN has_table_privilege(r.authenticated_oid, t.oid, 'INSERT') THEN 'INSERT' END,
             CASE WHEN has_table_privilege(r.authenticated_oid, t.oid, 'UPDATE') THEN 'UPDATE' END,
             CASE WHEN has_table_privilege(r.authenticated_oid, t.oid, 'DELETE') THEN 'DELETE' END) AS auth_privs,
           concat_ws(',',
             CASE WHEN has_table_privilege(r.anon_oid, t.oid, 'SELECT') THEN 'SELECT' END,
             CASE WHEN has_table_privilege(r.anon_oid, t.oid, 'INSERT') THEN 'INSERT' END,
             CASE WHEN has_table_privilege(r.anon_oid, t.oid, 'UPDATE') THEN 'UPDATE' END,
             CASE WHEN has_table_privilege(r.anon_oid, t.oid, 'DELETE') THEN 'DELETE' END) AS anon_privs
  ) p
  WHERE t.tbl IN ('retro_presence', 'team_departures') OR t.tbl IN ('retro_moods', 'retro_mood_results', 'retro_card_reactions', 'retro_polls', 'retro_poll_answers', 'retro_card_same', 'retro_builds', 'retro_words')

  -- Row level security --------------------------------------------------------------
  UNION ALL
  SELECT 'RLS-' || lpad(t.ord::text, 2, '0'), 'rls', 'RLS enabled on public.' || t.tbl, 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL' WHEN t.relrowsecurity THEN 'PASS' ELSE 'FAIL' END,
    'row level security enabled',
    CASE WHEN t.oid IS NULL THEN 'table missing'
         WHEN t.relrowsecurity THEN 'enabled; ' || (SELECT count(*) FROM policies p WHERE p.tbl = t.tbl) || ' policies'
         ELSE 'DISABLED' END,
    CASE WHEN t.oid IS NOT NULL AND NOT t.relrowsecurity
         THEN 'With RLS disabled, table privileges alone decide what API roles can read and change. Investigate before deploying.'
         ELSE '' END
  FROM tables t

  -- Policies of migrations 056 and 057 ------------------------------------------------
  -- Structure comes from pg_depend (tables, columns and functions referenced by
  -- the policy expressions). It shows what a policy refers to, not that its
  -- predicate grants the intended rows.
  UNION ALL
  SELECT 'POL-01', 'policies', 'retro_cards SELECT for team members (056)', 'required',
    CASE WHEN m.by_name THEN 'PASS' WHEN m.by_shape THEN 'WARN' ELSE 'FAIL' END,
    'permissive SELECT policy "Team members can view cards" referencing retros, team_members and auth.uid(), directly or through my_team_retro_ids() (064) or my_open_retro_ids() (070)',
    CASE WHEN m.by_name THEN 'found; references match'
         WHEN m.by_shape THEN 'a policy with these references exists under another name'
         WHEN m.name_only THEN 'name found; references differ'
         ELSE 'not found' END,
    CASE WHEN m.by_name THEN ''
         ELSE 'Created by migration 056; without it, team members who are not participants are likely unable to read cards. See docs/database-readiness.md, section 7.' END
  FROM (SELECT
          coalesce(bool_or(p.polname = 'Team members can view cards' AND shape), false) AS by_name,
          coalesce(bool_or(shape), false) AS by_shape,
          coalesce(bool_or(p.polname = 'Team members can view cards'), false) AS name_only
        FROM (SELECT p.*, (p.polcmd = 'r' AND p.polpermissive
                           AND ((coalesce(pr.tables @> ARRAY['retros', 'team_members'], false)
                                 AND coalesce(pr.uses_auth_uid, false))
                                OR EXISTS (SELECT 1 FROM board_access b
                                           WHERE b.policy_oid = p.oid AND b.proname IN ('my_team_retro_ids', 'my_open_retro_ids') AND b.ok))) AS shape
                FROM policies p
                LEFT JOIN policy_refs pr ON pr.policy_oid = p.oid
               WHERE p.tbl = 'retro_cards') p) m

  UNION ALL
  SELECT x.id, 'policies', 'action_items ' || x.cmd_name || ' limited to the moderator (057)', 'required',
    CASE WHEN NOT EXISTS (SELECT 1 FROM pub WHERE tbl = 'action_items') THEN 'FAIL'
         WHEN m.expected_ok AND m.others = 0 THEN 'PASS'
         ELSE 'FAIL' END,
    'exactly one permissive ' || x.cmd_name || ' policy, "' || x.polname
      || '", referencing retros.moderator_id, retros.created_by and auth.uid()',
    CASE WHEN m.expected_ok THEN 'expected policy found' ELSE 'expected policy missing or with other references' END
      || '; other permissive ' || x.cmd_name || ' policies: ' || m.others,
    CASE WHEN m.expected_ok AND m.others = 0 THEN ''
         WHEN m.others > 0 THEN 'Permissive policies are combined with OR, so another one can widen the moderator rule. Migration 057 drops them; review whether it ran.'
         ELSE 'Created by migration 057. See docs/database-readiness.md, section 7.' END
  FROM (VALUES
    ('POL-02', 'a', 'INSERT', 'Moderators can create action items'),
    ('POL-03', 'd', 'DELETE', 'Moderators can delete action items')
  ) AS x (id, cmd, cmd_name, polname)
  CROSS JOIN LATERAL (
    SELECT
      coalesce(bool_or(p.polname = x.polname AND p.polcmd = x.cmd::"char" AND p.polpermissive
                       AND coalesce(pr.columns @> ARRAY['retros.moderator_id', 'retros.created_by'], false)
                       AND coalesce(pr.uses_auth_uid, false)), false) AS expected_ok,
      count(*) FILTER (WHERE p.polpermissive AND p.polcmd IN (x.cmd::"char", '*') AND p.polname <> x.polname) AS others
    FROM policies p
    LEFT JOIN policy_refs pr ON pr.policy_oid = p.oid
    WHERE p.tbl = 'action_items'
  ) m

  -- Policies of migrations 063 and 064 ------------------------------------------------
  UNION ALL
  SELECT 'POL-06', 'policies', 'retro_groups SELECT works in the change feed (063)', 'required',
    CASE WHEN count(*) = 0 OR bool_or(x.headers) THEN 'FAIL' ELSE 'PASS' END,
    'a SELECT policy that does not read request.headers, which realtime never sets',
    CASE WHEN count(*) = 0 THEN 'no SELECT policy' WHEN bool_or(x.headers) THEN 'reads request.headers' ELSE 'does not read request.headers' END,
    CASE WHEN bool_or(x.headers) THEN 'Every group change makes the feed fail, and changes saved at the same moment arrive only with the next poll. Apply migration 063.' ELSE '' END
  FROM (SELECT pg_get_expr(q.polqual, q.polrelid) LIKE '%request.headers%' AS headers
        FROM pg_policy q JOIN policies p ON p.oid = q.oid WHERE p.tbl = 'retro_groups' AND p.polcmd IN ('r', '*')) x

  UNION ALL
  SELECT 'POL-07', 'policies', 'Board policies use the lookup functions (064)', 'required',
    CASE WHEN count(*) FILTER (WHERE b.ok) = 8 THEN 'PASS' ELSE 'FAIL' END,
    'the 8 policies of migration 064 ask my_retro_ids, my_participant_ids, my_team_retro_ids or, since 070, my_open_retro_ids (SECURITY DEFINER, empty search_path, auth.uid())',
    count(*) FILTER (WHERE b.ok) || ' of 8',
    CASE WHEN count(*) FILTER (WHERE b.ok) = 8 THEN '' ELSE 'Without them, reading a board, voting and the change feed get slower with every retro ever held (064), an old entry opens a retro for somebody who left the team (074), or members who did not take part see a closed retro without its groups and votes (083). Compare my_retro_ids() with all three.' END
  FROM (VALUES
    ('retro_groups', 'Participants can view groups', 'my_retro_ids'), ('retro_votes', 'Participants can view votes', 'my_retro_ids'),
    ('retro_cards', 'Participants can view cards', 'my_retro_ids'), ('retro_cards', 'Team members can view cards', 'my_open_retro_ids'),
    ('action_items', 'Participants can view action items', 'my_retro_ids'), ('action_items', 'Team members can view action items', 'my_team_retro_ids'),
    ('retro_votes', 'Participants can vote', 'my_participant_ids'), ('retro_votes', 'Participants can retract votes', 'my_participant_ids')
  ) AS e (tbl, polname, fn)
  LEFT JOIN policies p ON p.tbl = e.tbl AND p.polname = e.polname
  LEFT JOIN board_access b ON b.policy_oid = p.oid
    -- Whether 070 is there is for POL-11 to say.
    AND (b.proname = e.fn OR e.fn = 'my_open_retro_ids' AND b.proname = 'my_team_retro_ids')

  UNION ALL
  SELECT 'POL-31', 'policies', 'Votes of others can be read only once voting has ended (087)', 'required',
    CASE WHEN count(*) = 1 AND bool_and(x.ok) THEN 'PASS' ELSE 'FAIL' END,
    'exactly one policy for reading votes: one''s own, or those of my_counted_retro_ids()',
    coalesce(string_agg('"' || x.polname || '"' || CASE WHEN x.ok THEN '' ELSE ' gives out more' END, ', '), 'none'),
    CASE WHEN count(*) = 1 AND bool_and(x.ok) THEN '' ELSE 'People, the moderator too, can see through the API or the change feed who voted for what while others still vote. Apply migration 087; look at any other rule.' END
  FROM (SELECT p.polname, regexp_replace(replace(pg_get_expr(q.polqual, q.polrelid), 'public.', ''), '\s+', ' ', 'g')
          = '((retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)) AND ((participant_id IN ( SELECT my_participant_ids() AS my_participant_ids)) OR (retro_id IN ( SELECT my_counted_retro_ids() AS my_counted_retro_ids))))' AS ok
        FROM policies p JOIN pg_policy q ON q.oid = p.oid
        WHERE p.tbl = 'retro_votes' AND p.polpermissive AND p.polcmd IN ('r', '*')) x

  UNION ALL
  SELECT 'POL-08', 'policies', 'Nobody joins a team without an invitation or a retro link (065)', 'required',
    CASE WHEN count(*) FILTER (WHERE p.polname = 'Owners can add members' AND p.polcmd = 'a') = 1
          AND count(*) FILTER (WHERE p.polname <> 'Owners can add members') = 0 THEN 'PASS' ELSE 'FAIL' END,
    'exactly one permissive INSERT policy on team_members, "Owners can add members"',
    coalesce(string_agg('"' || p.polname || '"', ', ' ORDER BY p.polname), 'none'),
    CASE WHEN count(*) FILTER (WHERE p.polname <> 'Owners can add members') > 0
         THEN 'Permissive policies are combined with OR, so another one can let people add themselves to any team. Apply migration 065; if it was added under another name, review it.'
         WHEN count(*) = 0 THEN 'Without it nobody can create a team.' ELSE '' END
  FROM policies p
  WHERE p.tbl = 'team_members' AND p.polpermissive AND p.polcmd IN ('a', '*')

  UNION ALL
  SELECT 'POL-09', 'policies', 'Invite codes are readable for members of their team only (067)', 'required',
    CASE WHEN bool_and(x.asks_caller) THEN 'PASS' ELSE 'FAIL' END,
    'at least one permissive SELECT policy on invite_links, and each asks who is calling',
    coalesce('not asking: ' || string_agg('"' || x.polname || '"', ', ' ORDER BY x.polname) FILTER (WHERE NOT x.asks_caller),
             CASE WHEN count(*) = 0 THEN 'no SELECT policy' ELSE 'all ask' END),
    CASE WHEN bool_and(x.asks_caller) THEN ''
         ELSE 'Otherwise every invite code can be listed and used to join any team. Apply migration 067 once the application uses invite_team_name() (066).' END
  FROM (SELECT p.polname, pg_get_expr(q.polqual, q.polrelid) LIKE '%auth.uid()%' OR pg_get_expr(q.polqual, q.polrelid) LIKE '%is_team_member(%' AS asks_caller
        FROM pg_policy q JOIN policies p ON p.oid = q.oid
        WHERE p.tbl = 'invite_links' AND p.polpermissive AND p.polcmd IN ('r', '*')) x

  UNION ALL
  SELECT 'POL-10', 'policies', 'Only the author can delete a card, while they take part (054, 074)', 'required',
    CASE WHEN count(*) = 1 AND bool_and(x.polname = 'Authors can delete own cards' AND x.rule = '((author_id = auth.uid()) AND (retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)))') THEN 'PASS' ELSE 'FAIL' END,
    'exactly one permissive DELETE policy on retro_cards, "Authors can delete own cards", for the author in one of my_retro_ids()',
    coalesce(string_agg('"' || x.polname || '"', ', ' ORDER BY x.polname), 'none'),
    CASE WHEN count(*) = 1 AND bool_and(x.polname = 'Authors can delete own cards' AND x.rule = '((author_id = auth.uid()) AND (retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)))') THEN ''
         ELSE 'Permissive policies are combined with OR, so another one can let people delete the cards of others; protect_card_owner() (069) does not look at deleting. Without my_retro_ids(), people who left the team can delete what they wrote. See migrations 054 and 074.' END
  FROM (SELECT p.polname, replace(pg_get_expr(q.polqual, q.polrelid), 'public.', '') AS rule
        FROM pg_policy q JOIN policies p ON p.oid = q.oid
        WHERE p.tbl = 'retro_cards' AND p.polpermissive AND p.polcmd IN ('d', '*')) x

  UNION ALL
  SELECT 'POL-14', 'policies', 'People act for themselves only: joining, leaving, taking part, own cards (074)', 'required',
    CASE WHEN count(*) FILTER (WHERE x.good) = 5 AND count(*) = 5 THEN 'PASS' ELSE 'FAIL' END,
    'the 5 rules of migration 074, and no other permissive rule that adds, changes or removes members and participants or invites',
    coalesce('unexpected or different: ' || string_agg('"' || x.polname || '" on ' || x.tbl, ', ' ORDER BY x.tbl, x.polname) FILTER (WHERE NOT x.good), count(*) FILTER (WHERE x.good) || ' of 5'),
    CASE WHEN count(*) FILTER (WHERE x.good) = 5 AND count(*) = 5 THEN ''
         ELSE 'Permissive policies are combined with OR. A wider one lets people add others to a team or a retro without asking them, or change cards after leaving. Review it; 074 repairs its own.' END
  FROM (SELECT p.tbl, p.polname, coalesce(e.polname IS NOT NULL AND q.polcmd = e.cmd::"char"
            AND regexp_replace(replace(pg_get_expr(CASE e.cmd WHEN 'a' THEN q.polwithcheck ELSE q.polqual END, q.polrelid), 'public.', ''), '\s+', ' ', 'g') = e.rule, false) AS good
        FROM policies p JOIN pg_policy q ON q.oid = p.oid
        LEFT JOIN (VALUES
          ('team_members', 'Owners can add members', 'a', '((user_id = auth.uid()) AND is_team_owner(team_id))'),
          ('team_members', 'Owners can remove members', 'd', '(is_team_owner(team_id) AND (user_id <> auth.uid()))'),
          ('team_members', 'Members can leave team', 'd', '((user_id = auth.uid()) AND (auth.uid() <> ( SELECT teams.owner_id FROM teams WHERE (teams.id = team_members.team_id))))'),
          ('retro_participants', 'Users can insert participants', 'a', '(((user_id = auth.uid()) OR (user_id IS NULL)) AND (EXISTS ( SELECT 1 FROM (retros r JOIN team_members tm ON ((tm.team_id = r.team_id))) WHERE ((r.id = retro_participants.retro_id) AND (tm.user_id = auth.uid())))))'),
          ('retro_cards', 'Author can reveal card', 'w', '((author_id = auth.uid()) AND (retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)))')
        ) AS e (tbl, polname, cmd, rule) ON e.tbl = p.tbl AND e.polname = p.polname
        WHERE p.polpermissive AND (p.tbl IN ('team_members', 'retro_participants') AND p.polcmd <> 'r' OR p.tbl = 'retro_cards' AND p.polname = 'Author can reveal card')) x

  UNION ALL
  SELECT 'POL-15', 'policies', 'Templates are changed by who made them, while they are in the team (075)', 'required',
    CASE WHEN count(*) = 3 AND bool_and(x.good) THEN 'PASS' ELSE 'FAIL' END,
    'the 3 rules for adding, changing and deleting on retro_templates, and no other permissive one',
    coalesce('unexpected or different: ' || string_agg('"' || x.polname || '"', ', ' ORDER BY x.polname) FILTER (WHERE NOT x.good), count(*) || ' of 3'),
    CASE WHEN count(*) = 3 AND bool_and(x.good) THEN '' ELSE 'Permissive policies are combined with OR. Without is_team_member(), people who left the team can still change and delete its templates. Apply migration 075.' END
  FROM (SELECT p.polname, coalesce(e.polname IS NOT NULL AND q.polcmd = e.cmd::"char" AND (q.polwithcheck IS NULL OR e.cmd = 'a')
            AND replace(pg_get_expr(CASE e.cmd WHEN 'a' THEN q.polwithcheck ELSE q.polqual END, q.polrelid), 'public.', '') = e.rule, false) AS good
        FROM policies p JOIN pg_policy q ON q.oid = p.oid
        LEFT JOIN (VALUES
          ('Team members can create templates', 'a', '(is_team_member(team_id) AND (auth.uid() = created_by))'),
          ('Template creator can update', 'w', '((created_by = auth.uid()) AND is_team_member(team_id))'),
          ('Template creator can delete', 'd', '((created_by = auth.uid()) AND is_team_member(team_id))')
        ) AS e (polname, cmd, rule) ON e.polname = p.polname
        WHERE p.tbl = 'retro_templates' AND p.polpermissive AND p.polcmd <> 'r') x

  UNION ALL
  SELECT 'POL-16', 'policies', 'Nobody but the owner deletes a team, and nobody deletes a retro', 'required',
    CASE WHEN count(*) <= 1 AND coalesce(bool_and(x.good), true) THEN 'PASS' ELSE 'FAIL' END,
    'no permissive DELETE policy on teams but "Owners can delete teams", for the owner (may be there or not; no migration creates it), and none on retros',
    coalesce(string_agg('"' || x.polname || '" on ' || x.tbl, ', ' ORDER BY x.tbl, x.polname), 'none'),
    CASE WHEN count(*) <= 1 AND coalesce(bool_and(x.good), true) THEN ''
         ELSE 'Permissive policies are combined with OR. A wider one lets others delete a team without retros; one on retros lets people delete history, and then the team. Review it.' END
  FROM (SELECT p.tbl, p.polname, p.tbl = 'teams' AND p.polname = 'Owners can delete teams' AND q.polcmd = 'd'
            AND coalesce(pg_get_expr(q.polqual, q.polrelid) = '(owner_id = auth.uid())', false) AS good
        FROM policies p JOIN pg_policy q ON q.oid = p.oid
        WHERE p.tbl IN ('teams', 'retros') AND p.polpermissive AND p.polcmd IN ('d', '*')) x

  UNION ALL
  SELECT 'POL-11', 'policies', 'While people write, a card is read by its author only (070)', 'required',
    CASE WHEN x.others = 0 AND x.own AND x.open THEN 'PASS' ELSE 'FAIL' END,
    'exactly two permissive SELECT policies on retro_cards: one''s own cards in one''s retros, and the cards of my_open_retro_ids()',
    CASE WHEN x.own THEN 'own cards: as expected' ELSE 'own cards: missing or wider' END
      || CASE WHEN x.open THEN '; open retros: as expected' ELSE '; open retros: missing or wider' END || '; others: ' || x.others,
    CASE WHEN x.others = 0 AND x.own AND x.open THEN ''
         ELSE 'Permissive policies are combined with OR. With another one, the table and the change feed give people the texts of others while they write. Apply migration 070.' END
  FROM (SELECT
          count(*) FILTER (WHERE q.polname NOT IN ('Participants can view cards', 'Team members can view cards')) AS others,
          coalesce(bool_or(q.polname = 'Participants can view cards' AND q.rule = '((author_id = ( SELECT auth.uid() AS uid)) AND (retro_id IN ( SELECT my_retro_ids() AS my_retro_ids)))'), false) AS own,
          coalesce(bool_or(q.polname = 'Team members can view cards' AND q.rule = '(retro_id IN ( SELECT my_open_retro_ids() AS my_open_retro_ids))'
            AND EXISTS (SELECT 1 FROM board_access b WHERE b.policy_oid = q.oid AND b.proname = 'my_open_retro_ids' AND b.ok)), false) AS open
        FROM (SELECT p.oid, p.polname, replace(pg_get_expr(o.polqual, o.polrelid), 'public.', '') AS rule
              FROM policies p JOIN pg_policy o ON o.oid = p.oid
              WHERE p.tbl = 'retro_cards' AND p.polpermissive AND p.polcmd IN ('r', '*')) q) x

  UNION ALL
  SELECT 'POL-13', 'policies', 'Only participants join the live channel of a retro (073)', 'required',
    CASE WHEN count(*) FILTER (WHERE x.good) = 2 AND count(*) = 2 THEN 'PASS' ELSE 'FAIL' END,
    'exactly two policies on realtime.messages, for SELECT and INSERT to authenticated, and both ask my_retro_ids()',
    coalesce(string_agg('"' || x.polname || '"' || CASE WHEN x.good THEN '' ELSE ' (unexpected)' END, ', ' ORDER BY x.polname), 'none'),
    CASE WHEN count(*) FILTER (WHERE x.good) = 2 AND count(*) = 2 THEN ''
         WHEN count(*) FILTER (WHERE NOT x.good) > 0 THEN 'Policies are combined with OR, so another one can let more people in. Review it; 073 repairs its own two.'
         ELSE 'The application uses private channels: without these policies nobody can join one, and boards follow the database with the poll only. Apply migration 073.' END
  FROM (
    SELECT q.polname, q.polpermissive AND q.polcmd = e.cmd::"char" AND q.polroles = ARRAY[(SELECT authenticated_oid FROM roles)]
      AND EXISTS (SELECT 1 FROM pg_depend d JOIN fn ON fn.oid = d.refobjid
                  WHERE d.classid = 'pg_policy'::regclass AND d.objid = q.oid AND fn.nspname = 'public' AND fn.proname = 'my_retro_ids')
      AND pg_get_expr(coalesce(q.polqual, q.polwithcheck), q.polrelid) LIKE '%topic()%' AS good
    FROM pg_policy q
    JOIN rel r ON r.oid = q.polrelid AND r.nspname = 'realtime' AND r.relname = 'messages'
    LEFT JOIN (VALUES ('Participants can listen to their retro', 'r'), ('Participants can send to their retro', 'a')) AS e (polname, cmd)
      ON e.polname = q.polname
  ) x

  UNION ALL
  SELECT 'KEY-10', 'keys', 'One open poll in a retro at most (079)', 'required',
    CASE WHEN count(*) = 1 THEN 'PASS' ELSE 'FAIL' END,
    'unique, valid index on public.retro_polls (retro_id) WHERE closed_at IS NULL',
    CASE WHEN count(*) = 1 THEN 'found' ELSE 'missing or different' END,
    CASE WHEN count(*) = 1 THEN '' ELSE 'Two requests at the same moment can start two polls. Apply migration 079.' END
  FROM pg_index i JOIN pub t ON t.oid = i.indrelid AND t.tbl = 'retro_polls'
  WHERE i.indisunique AND i.indisvalid AND i.indnkeyatts = 1
    AND pg_get_indexdef(i.indexrelid, 1, true) = 'retro_id' AND pg_get_expr(i.indpred, i.indrelid) = '(closed_at IS NULL)'

  -- pg_cron shows everybody their own jobs only: whoever applied the migrations sees these.
  UNION ALL
  SELECT 'KEEP-01', 'retention', 'Old answers to check-ins and polls and old words are deleted every hour (076, 079, 090)', 'required',
    CASE WHEN d.retention_jobs = '3' THEN 'PASS' WHEN d.has_jobs AND d.retention_jobs IS NULL THEN 'UNKNOWN' ELSE 'FAIL' END,
    'three active jobs of pg_cron at every full hour: delete-expired-moods, delete-expired-poll-answers and delete-expired-words',
    CASE WHEN NOT d.has_jobs THEN 'pg_cron is not there' ELSE coalesce(d.retention_jobs || ' of 3', 'cannot be read by ' || current_user) END,
    CASE WHEN d.retention_jobs = '3' THEN '' ELSE 'Single answers of forgotten lobbies and polls would stay longer than the privacy policy says. Run this as the role that applies migrations; then apply 076, 079 and 090 again.' END
  FROM dynamic d
  UNION ALL
  SELECT 'KEEP-02', 'retention', 'Every answer ends 22 to 23 hours after it was given (076, 079, 090)', 'required',
    CASE WHEN count(*) = 3 THEN 'PASS' ELSE 'FAIL' END,
    'expires_at of retro_moods, retro_poll_answers and retro_words: the full hour of now, and 23 hours', count(*) || ' of 3',
    CASE WHEN count(*) = 3 THEN '' ELSE 'Compare the default of expires_at with migrations 076, 079 and 090.' END
  FROM pg_attrdef x JOIN pub t ON t.oid = x.adrelid AND t.tbl IN ('retro_moods', 'retro_poll_answers', 'retro_words')
  JOIN pg_attribute a ON a.attrelid = x.adrelid AND a.attnum = x.adnum AND a.attname = 'expires_at'
  WHERE pg_get_expr(x.adbin, x.adrelid) LIKE '%date_trunc(''hour''::text, clock_timestamp(), ''UTC''::text) + ''23:00:00''::interval%'

  UNION ALL
  SELECT 'POL-04', 'policies', 'Every application table has policies, except those that are closed to direct access', 'required',
    CASE WHEN count(*) FILTER (WHERE t.oid IS NOT NULL AND t.tbl NOT IN ('retro_presence', 'team_departures', 'retro_moods', 'retro_mood_results', 'retro_card_reactions', 'retro_polls', 'retro_poll_answers', 'retro_card_same', 'retro_builds', 'retro_words')
                                 AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.tbl = t.tbl)) = 0
         THEN 'PASS' ELSE 'WARN' END,
    'at least one policy per RLS table (retro_presence, team_departures and the tables of 076, 078, 079, 086, 089 and 090 have none by design)',
    coalesce('without policies: ' || string_agg(t.tbl, ', ') FILTER (
       WHERE t.oid IS NOT NULL AND t.tbl NOT IN ('retro_presence', 'team_departures', 'retro_moods', 'retro_mood_results', 'retro_card_reactions', 'retro_polls', 'retro_poll_answers', 'retro_card_same', 'retro_builds', 'retro_words')
         AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.tbl = t.tbl)), 'all covered'),
    'With RLS enabled and no policy, API roles get no rows from the table.'
  FROM tables t

  UNION ALL
  SELECT 'POL-05', 'policies', 'No SELECT policy reads its own table (heuristic)', 'required',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
    'no policy for SELECT or ALL whose USING expression queries the table it protects',
    coalesce(string_agg(quote_ident(p.polname) || ' on ' || p.tbl, ', ' ORDER BY p.tbl, p.polname), 'none'),
    CASE WHEN count(*) = 0 THEN ''
         ELSE 'PostgreSQL rejects every query that applies such a policy ("infinite recursion detected in policy"). Known defect of databases built from 029: see RN-031 in docs/database-readiness.md, section 3.' END
  FROM policies p
  JOIN pg_policy pp ON pp.oid = p.oid
  WHERE p.polcmd IN ('r', '*')
    AND pg_get_expr(pp.polqual, pp.polrelid) ~ ('(FROM|JOIN) \(*(public\.)?' || p.tbl || '\M')

  -- Functions -------------------------------------------------------------------------
  UNION ALL
  SELECT f.id, 'functions', 'Function public.' || f.name || '(' || f.argtypes || ')', 'required',
    CASE WHEN f.oid IS NULL THEN 'FAIL'
         WHEN f.identity_args IS NOT NULL AND f.actual_args <> f.identity_args THEN 'FAIL'
         WHEN f.actual_result <> f.result THEN 'FAIL'
         WHEN f.security IS NOT NULL AND f.actual_security <> f.security THEN 'FAIL'
         WHEN f.fingerprint_found < cardinality(f.fingerprint) THEN 'FAIL'
         WHEN f.search_path AND NOT f.has_search_path THEN 'WARN'
         WHEN f.overloads > 1 THEN 'WARN'
         ELSE 'PASS' END,
    concat_ws('; ',
      'args (' || coalesce(f.identity_args, 'any names') || ')',
      'returns ' || f.result,
      'SECURITY ' || CASE f.security WHEN 'definer' THEN 'DEFINER' WHEN 'invoker' THEN 'INVOKER' ELSE 'not checked' END,
      CASE WHEN f.search_path THEN 'search_path=public or empty' END,
      'definition fingerprint of migration ' || f.source || ' (heuristic)'),
    CASE WHEN f.oid IS NULL THEN 'missing'
         ELSE concat_ws('; ',
           'args (' || f.actual_args || ')',
           'returns ' || f.actual_result,
           'SECURITY ' || upper(f.actual_security),
           coalesce(f.actual_search_path, 'no search_path'),
           'fingerprint ' || f.fingerprint_found || '/' || cardinality(f.fingerprint),
           CASE WHEN f.overloads > 1 THEN f.overloads || ' functions with this name' END) END,
    CASE WHEN f.oid IS NULL
         THEN 'Created by migration ' || f.source || '. See docs/database-readiness.md, section 7.'
         WHEN f.identity_args IS NOT NULL AND f.actual_args <> f.identity_args
         THEN 'Argument names differ. PostgREST passes RPC arguments by name, so calls from the application fail.'
         WHEN f.actual_result <> f.result
         THEN 'Return type differs from migration ' || f.source || '.'
         WHEN f.security = 'invoker' AND f.actual_security = 'definer'
         THEN 'Must be SECURITY INVOKER: as SECURITY DEFINER, current_user is the function owner, so the check against the API roles never matches.'
         WHEN f.security = 'definer' AND f.actual_security = 'invoker'
         THEN 'Must be SECURITY DEFINER: as SECURITY INVOKER it runs with the caller''s privileges and RLS, so its reads and writes can be refused.'
         WHEN f.fingerprint_found < cardinality(f.fingerprint)
         THEN 'The installed definition does not contain the text expected from migration ' || f.source
              || ' (heuristic). Compare pg_get_functiondef() with that migration before changing anything; correct it with a new reviewed migration, not by re-running old ones.'
         WHEN f.overloads > 1 THEN 'Several functions share this name; PostgREST may not resolve the call. Review.'
         WHEN f.search_path AND NOT f.has_search_path THEN 'No fixed search_path; the migration sets one.'
         ELSE '' END
  FROM functions f

  -- Triggers ---------------------------------------------------------------------------
  UNION ALL
  SELECT t.id, 'triggers', 'Trigger ' || t.tgname || ' on ' || t.nsp || '.' || t.tbl, 'required',
    CASE WHEN t.rel_oid IS NULL OR t.tgtype IS NULL THEN 'FAIL'
         WHEN NOT coalesce(t.expected_function, false)
           OR (t.tgtype & 1) = 0                                -- not FOR EACH ROW
           OR ((t.tgtype & 2) <> 0) <> t.before                 -- BEFORE / AFTER
           OR (t.tgtype & 64) <> 0                              -- INSTEAD OF
           OR (t.tgtype & 60) <> t.events                       -- INSERT/DELETE/UPDATE/TRUNCATE
           OR t.actual_update_of IS DISTINCT FROM
              CASE WHEN t.update_of IS NULL THEN NULL ELSE ARRAY[t.update_of] END THEN 'FAIL'
         WHEN t.tgenabled IN ('D', 'R') OR t.conditional THEN 'FAIL'
         ELSE 'PASS' END,
    concat_ws(' ', CASE WHEN t.before THEN 'BEFORE' ELSE 'AFTER' END,
      concat_ws(' OR ',
        CASE WHEN (t.events & 4) <> 0 THEN 'INSERT' END,
        CASE WHEN (t.events & 8) <> 0 THEN 'DELETE' END,
        CASE WHEN (t.events & 16) <> 0 THEN 'UPDATE' END),
      CASE WHEN t.update_of IS NOT NULL THEN 'OF ' || t.update_of END,
      'FOR EACH ROW EXECUTE FUNCTION public.' || t.fn_name || '(); enabled or enabled always (migration ' || t.source || ')'),
    CASE WHEN t.rel_oid IS NULL THEN 'table missing'
         WHEN t.tgtype IS NULL THEN 'missing'
         ELSE concat_ws(' ',
                CASE WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF' WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE' ELSE 'AFTER' END,
                concat_ws(' OR ',
                  CASE WHEN (t.tgtype & 4) <> 0 THEN 'INSERT' END,
                  CASE WHEN (t.tgtype & 8) <> 0 THEN 'DELETE' END,
                  CASE WHEN (t.tgtype & 16) <> 0 THEN 'UPDATE' END,
                  CASE WHEN (t.tgtype & 32) <> 0 THEN 'TRUNCATE' END),
                CASE WHEN t.actual_update_of IS NOT NULL THEN 'OF ' || array_to_string(t.actual_update_of, ', ') END,
                CASE WHEN (t.tgtype & 1) <> 0 THEN 'FOR EACH ROW' ELSE 'FOR EACH STATEMENT' END,
                CASE WHEN t.conditional THEN 'WHEN (...)' END,
                'EXECUTE FUNCTION ' || coalesce(t.actual_function, '?') || ';',
                t.mode) END,
    CASE WHEN t.tgtype IS NULL
         THEN 'Created by migration ' || t.source || '. See docs/database-readiness.md, section 7.'
         WHEN t.tgenabled = 'R'
         THEN 'Replica-only triggers do not fire for normal sessions, so this guard is inactive. Find out why it was changed before enabling it.'
         WHEN t.tgenabled = 'D'
         THEN 'The trigger is disabled, so this guard is inactive. Find out why before enabling it.'
         WHEN t.conditional
         THEN 'The trigger has a WHEN condition, so it does not fire for every row. No migration adds one. Review it.'
         WHEN NOT coalesce(t.expected_function, false)
         THEN 'The trigger calls a different function than public.' || t.fn_name || '(). Review it.'
         WHEN t.actual_update_of IS DISTINCT FROM CASE WHEN t.update_of IS NULL THEN NULL ELSE ARRAY[t.update_of] END
         THEN 'The UPDATE OF column list differs, so the trigger fires for other updates than intended. Review it.'
         WHEN (t.tgtype & 125) <> (CASE WHEN t.before THEN 2 ELSE 0 END) + t.events + 1
         THEN 'Timing, events or row level differ from migration ' || t.source || '. Review it.'
         ELSE '' END
  FROM triggers t

  UNION ALL
  SELECT 'TRG-07', 'triggers', 'Legacy trigger on_group_dissolution on public.retro_cards', 'required',
    CASE WHEN x.present THEN 'WARN' ELSE 'PASS' END,
    'absent: groups are dissolved by dissolve_group_if_empty() (051)',
    CASE WHEN x.present THEN 'present (created by 017 in the incremental history, never dropped)' ELSE 'absent' END,
    CASE WHEN x.present
         THEN 'Known difference of databases built from 001-028. Both mechanisms dissolve groups. Leave it until RN-031 decides.'
         ELSE '' END
  FROM (SELECT EXISTS (SELECT 1 FROM pg_trigger tg JOIN pub t ON t.oid = tg.tgrelid AND t.tbl = 'retro_cards'
                        WHERE tg.tgname = 'on_group_dissolution' AND NOT tg.tgisinternal) AS present) x

  -- Execute privileges -------------------------------------------------------------------
  UNION ALL
  SELECT replace(f.id, 'FN-', 'EXE-'), 'privileges', 'EXECUTE on public.' || f.name || '(' || f.argtypes || ')', 'required',
    CASE WHEN f.oid IS NULL THEN 'FAIL'
         WHEN (SELECT authenticated_oid FROM roles) IS NULL OR (SELECT anon_oid FROM roles) IS NULL THEN 'UNKNOWN'
         WHEN NOT f.auth_exec THEN 'FAIL'
         WHEN f.revoke_anon AND f.anon_exec THEN 'WARN'
         ELSE 'PASS' END,
    'authenticated: EXECUTE' || CASE WHEN f.revoke_anon THEN '; anon: none (revoked by migration ' || f.source || ')' ELSE '' END,
    CASE WHEN f.oid IS NULL THEN 'function missing'
         WHEN (SELECT authenticated_oid FROM roles) IS NULL OR (SELECT anon_oid FROM roles) IS NULL THEN 'roles missing'
         ELSE 'authenticated: ' || CASE WHEN f.auth_exec THEN 'EXECUTE' ELSE 'none' END
           || '; anon: ' || CASE WHEN f.anon_exec THEN 'EXECUTE' ELSE 'none' END END,
    CASE WHEN f.oid IS NOT NULL AND f.auth_exec IS FALSE THEN 'Signed-in users cannot call this RPC. Compare the grants with the migration.'
         WHEN f.revoke_anon AND f.anon_exec THEN 'anon can call it. The function checks auth.uid(), but the migration revokes this; review.'
         ELSE '' END
  FROM functions f
  WHERE f.called_by_app

  -- SECURITY DEFINER functions bypass row level security, so each one counts.
  UNION ALL
  SELECT 'SEC-01', 'privileges', 'Internal functions are not callable through the API', 'required',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
    'no EXECUTE for authenticated and anon on action_review_evidence, required_action_items (059), takes_part_in_retro, still_takes_part, retro_link_admits, invite_admits (074), finish_poll and hold_moderated_retro (079), may_see_retro (083), first_topic (087), and the deletion of old answers (076, 079)',
    coalesce('callable: ' || string_agg(f.name, ', '), 'not callable'),
    CASE WHEN count(*) = 0 THEN ''
         ELSE 'They answer about every team and person without checking the caller. Compare the grants with migrations 059, 074 and 079.' END
  FROM functions f
  WHERE f.name IN ('action_review_evidence', 'required_action_items', 'takes_part_in_retro', 'still_takes_part', 'retro_link_admits', 'invite_admits', 'finish_poll', 'hold_moderated_retro', 'may_see_retro', 'first_topic', 'delete_expired_moods', 'delete_expired_poll_answers') AND f.oid IS NOT NULL AND (f.auth_exec OR f.anon_exec)

  UNION ALL
  SELECT 'SEC-02', 'privileges', 'No unknown SECURITY DEFINER function in public', 'required',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'WARN' END,
    'every SECURITY DEFINER function that is not part of an extension comes from a migration',
    coalesce('unknown: ' || string_agg(p.proname || '(' || oidvectortypes(p.proargtypes) || ')', ', ' ORDER BY p.proname), 'none'),
    CASE WHEN count(*) = 0 THEN ''
         ELSE 'It runs with the rights of its owner and may bypass row level security and the guards. Find out where it comes from.' END
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef
    AND NOT EXISTS (SELECT 1 FROM expected_functions e
                     WHERE e.name = p.proname AND e.argtypes = replace(oidvectortypes(p.proargtypes), 'public.', ''))
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    -- Migration 072 (notifications, optional; its own check is 989): not for visitors, and with a fixed search_path.
    AND NOT (p.proname || '(' || oidvectortypes(p.proargtypes) || ')' IN (
               'save_push_subscription(text, text, text)', 'remove_push_subscription(text, text, text)', 'assert_push_sender(text)',
               'claim_retro_notification(text, uuid)', 'claim_test_notification(text, text)', 'drop_push_subscriptions(text, uuid[])')
             AND 'search_path=""' = ANY (coalesce(p.proconfig, '{}'))
             AND NOT has_function_privilege((SELECT anon_oid FROM roles), p.oid, 'EXECUTE'))
    -- Only in the incremental history (002-022).
    -- action_review_paused: supabase/operations, reported by CAR-04.
    AND p.proname NOT IN ('action_review_paused', 'get_user_team_ids', 'is_team_owner', 'handle_group_dissolution')
    -- Migrations 064 and 070, as long as they answer about the caller only (see POL-07 and POL-11).
    AND NOT (p.proname IN ('my_retro_ids', 'my_participant_ids', 'my_team_retro_ids', 'my_open_retro_ids') AND p.pronargs = 0
             AND 'search_path=""' = ANY (coalesce(p.proconfig, '{}')) AND p.prosrc ILIKE '%auth.uid()%')

  UNION ALL
  SELECT 'POL-12', 'policies', 'Cards are taken while people write, and those on their way when writing ends (071)', 'required',
    CASE WHEN x.others = 0 AND x.own THEN 'PASS' ELSE 'FAIL' END,
    'exactly one permissive INSERT policy on retro_cards: participants, in writing or in the first 15 seconds of grouping',
    CASE WHEN x.own THEN 'as expected' ELSE 'missing or different' END || '; others: ' || x.others,
    CASE WHEN x.others > 0 THEN 'Permissive policies are combined with OR: with another one, cards can be added at other times. Review it.'
         WHEN NOT x.own THEN 'A card sent just before writing ends is refused, or cards are taken at other times. Apply migration 071.' ELSE '' END
  FROM (SELECT count(*) FILTER (WHERE p.polname <> 'Participants can create cards') AS others,
          coalesce(bool_or(p.polname = 'Participants can create cards' AND p.polcmd = 'a'
            AND regexp_replace(replace(pg_get_expr(o.polwithcheck, o.polrelid), 'public.', ''), '\s+', ' ', 'g')
              = '((EXISTS ( SELECT 1 FROM retro_participants rp WHERE ((rp.retro_id = retro_cards.retro_id) AND (rp.user_id = auth.uid())))) AND (EXISTS ( SELECT 1 FROM retros r WHERE ((r.id = retro_cards.retro_id) AND ((r.phase = ''write''::text) OR ((r.phase = ''group''::text) AND ((r.phase_started_at >= (now() - ''00:00:15''::interval)) AND (r.phase_started_at <= (now() + ''00:00:05''::interval)))))))))'), false) AS own
        FROM policies p JOIN pg_policy o ON o.oid = p.oid
        WHERE p.tbl = 'retro_cards' AND p.polpermissive AND p.polcmd IN ('a', '*')) x

  UNION ALL
  SELECT 'PRIV-' || lpad(t.ord::text, 2, '0'), 'privileges', 'Table privileges of authenticated on public.' || e.tbl, 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL'
         WHEN r.authenticated_oid IS NULL THEN 'UNKNOWN'
         WHEN EXISTS (SELECT 1 FROM unnest(e.privs) p WHERE NOT has_table_privilege(r.authenticated_oid, t.oid, p)) THEN 'FAIL'
         ELSE 'PASS' END,
    array_to_string(e.privs, ', '),
    CASE WHEN t.oid IS NULL THEN 'table missing'
         WHEN r.authenticated_oid IS NULL THEN 'roles missing'
         ELSE coalesce('missing: ' || (SELECT string_agg(p, ', ') FROM unnest(e.privs) p
                                       WHERE NOT has_table_privilege(r.authenticated_oid, t.oid, p)), 'all granted') END,
    'Grants allow the statement; RLS policies still decide which rows. This does not prove runtime authorization.'
  FROM expected_table_privileges e
  JOIN tables t ON t.tbl = e.tbl
  CROSS JOIN roles r

  UNION ALL
  SELECT 'PRIV-30', 'privileges', 'Column privileges of the API roles on public.retro_cards (070)', 'required',
    CASE WHEN x.roles < 2 THEN 'UNKNOWN' WHEN x.wrong IS NULL THEN 'PASS' ELSE 'FAIL' END,
    'anon and authenticated read every column except content, theme, effect, sticker, kind, author_id and participant_id, change content, column_name, group_id and author_revealed only, and add cards without a total or a shown author',
    CASE WHEN x.roles < 2 THEN 'roles missing' ELSE coalesce(x.wrong, 'as expected') END,
    CASE WHEN x.wrong IS NULL THEN '' ELSE 'More: people learn who wrote a card, can find out by trying, or get texts from the change feed that were removed before writing ended. Less: the application cannot read or save cards. A new column needs a decision and a grant. Apply migrations 070 and 086.' END
  FROM (
    SELECT count(DISTINCT c.oid) AS roles,
      string_agg(c.rolname || ' ' || w.privilege || CASE WHEN w.has THEN ': too much, ' ELSE ': missing, ' END || w.col, '; ' ORDER BY c.rolname, w.privilege, w.col) FILTER (WHERE w.has <> w.wanted) AS wrong
    FROM pg_roles c
    LEFT JOIN LATERAL (
      SELECT k.privilege, a.attname::text AS col, has_column_privilege(c.oid, a.attrelid, a.attnum, k.privilege) AS has, a.attname = ANY (k.cols) AS wanted
      FROM (VALUES ('SELECT', ARRAY['id', 'retro_id', 'column_name', 'group_id', 'author_revealed', 'created_at', 'same_here', 'same_rev', 'shown_author']),
                   ('INSERT', ARRAY['id', 'retro_id', 'content', 'column_name', 'group_id', 'participant_id', 'author_id', 'author_revealed', 'created_at', 'theme', 'effect', 'sticker', 'kind']),
                   ('UPDATE', ARRAY['content', 'column_name', 'group_id', 'author_revealed'])) AS k (privilege, cols)
      JOIN pg_attribute a ON a.attrelid = to_regclass('public.retro_cards') AND a.attnum > 0 AND NOT a.attisdropped) w ON true
    WHERE c.rolname IN ('anon', 'authenticated')) x

  UNION ALL
  SELECT 'PRIV-31', 'privileges', 'In a profile only name and picture can be changed (074)', 'required',
    CASE WHEN x.roles < 2 OR x.cols = 0 THEN 'UNKNOWN' WHEN x.wrong IS NULL THEN 'PASS' ELSE 'FAIL' END,
    'authenticated changes full_name and avatar_url of public.users only, anon nothing',
    coalesce(x.wrong, 'as expected'),
    CASE WHEN x.wrong IS NULL THEN '' ELSE 'More: people can show teammates an e-mail address that is not theirs. Less: the settings page cannot save. Apply migration 074.' END
  FROM (
    SELECT count(DISTINCT c.oid) AS roles, count(a.attnum) AS cols,
      string_agg(c.rolname || CASE WHEN w.has THEN ': too much, ' ELSE ': missing, ' END || a.attname, '; ' ORDER BY c.rolname, a.attname) FILTER (WHERE w.has <> w.wanted) AS wrong
    FROM pg_roles c
    LEFT JOIN pg_attribute a ON a.attrelid = to_regclass('public.users') AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN LATERAL (SELECT has_column_privilege(c.oid, a.attrelid, a.attnum, 'UPDATE') AS has,
                              c.rolname = 'authenticated' AND a.attname IN ('full_name', 'avatar_url') AS wanted) w ON true
    WHERE c.rolname IN ('anon', 'authenticated')) x

  -- Realtime ------------------------------------------------------------------------------
  UNION ALL
  SELECT 'RT-00', 'realtime', 'Publication supabase_realtime', 'required',
    CASE WHEN NOT EXISTS (SELECT 1 FROM publication) THEN 'FAIL'
         WHEN EXISTS (SELECT 1 FROM publication WHERE pubinsert AND pubupdate AND pubdelete) THEN 'PASS'
         ELSE 'FAIL' END,
    'exists and publishes INSERT, UPDATE and DELETE',
    coalesce((SELECT 'exists; insert ' || pubinsert || ', update ' || pubupdate || ', delete ' || pubdelete
                FROM publication), 'missing'),
    'Realtime postgres_changes events depend on it. Configuration only; delivery is not tested here.'

  UNION ALL
  SELECT 'RT-' || lpad(t.ord::text, 2, '0'), 'realtime', 'public.' || e.tbl || ' in supabase_realtime', 'required',
    CASE WHEN t.oid IS NULL THEN 'FAIL'
         WHEN NOT pub.member THEN 'FAIL'
         WHEN t.relreplident <> 'f' THEN 'WARN'
         ELSE 'PASS' END,
    'member of the publication, REPLICA IDENTITY FULL',
    CASE WHEN t.oid IS NULL THEN 'table missing'
         ELSE CASE WHEN pub.member THEN 'member' ELSE 'not a member' END
           || '; replica identity '
           || CASE t.relreplident WHEN 'f' THEN 'FULL' WHEN 'd' THEN 'DEFAULT' WHEN 'n' THEN 'NOTHING' WHEN 'i' THEN 'INDEX' END END,
    CASE WHEN t.oid IS NOT NULL AND NOT pub.member
         THEN 'use-retro-realtime.ts subscribes to this table; changes are likely not delivered as events, and only polling would pick them up.'
         WHEN t.relreplident <> 'f'
         THEN 'Without FULL, UPDATE and DELETE events carry only the key columns, so filtered subscriptions may miss them.'
         ELSE '' END
  FROM expected_realtime e
  JOIN tables t ON t.tbl = e.tbl
  CROSS JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM publication p WHERE p.puballtables)
        OR EXISTS (SELECT 1 FROM pg_publication_rel pr JOIN publication p ON p.oid = pr.prpubid
                    WHERE pr.prrelid = t.oid) AS member
  ) pub

  -- Storage -----------------------------------------------------------------------------
  UNION ALL
  SELECT 'STO-01', 'storage', 'storage.objects policies for the avatars bucket (heuristic)', 'required',
    CASE WHEN o.oid IS NULL THEN 'UNKNOWN'
         WHEN s.policies >= 4 THEN 'PASS'
         ELSE 'WARN' END,
    '4 policies on storage.objects whose expressions mention ''avatars'' (043); compared as text',
    CASE WHEN o.oid IS NULL THEN 'storage.objects not found'
         ELSE s.policies || ' policies mentioning avatars' END,
    'Avatar upload in settings needs them (migration 043).'
  FROM (SELECT 1) one
  LEFT JOIN rel o ON o.nspname = 'storage' AND o.relname = 'objects'
  CROSS JOIN LATERAL (
    SELECT count(*) AS policies FROM pg_policy p
    WHERE p.polrelid = o.oid
      AND (coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
          ILIKE '%avatars%'
  ) s

  UNION ALL
  SELECT 'STO-02', 'storage', 'Public avatars bucket', 'required',
    CASE WHEN d.avatars_public_bucket IS NULL THEN 'UNKNOWN'
         WHEN d.avatars_public_bucket = '0' THEN 'FAIL'
         ELSE 'PASS' END,
    'a row in storage.buckets with id ''avatars'' and public = true (043)',
    CASE WHEN d.avatars_public_bucket IS NULL THEN 'not evaluated: ' || d.buckets_blocked
         WHEN d.avatars_public_bucket = '0' THEN 'no public avatars bucket'
         ELSE 'present' END,
    CASE WHEN d.avatars_public_bucket IS NULL
         THEN 'Run the script as a role that can read storage.buckets (the SQL editor default), or check the bucket in the dashboard.'
         WHEN d.avatars_public_bucket = '0' THEN 'Avatar upload needs it. Check the bucket in the dashboard.'
         ELSE '' END
  FROM dynamic d

  -- Migration history (informational) ---------------------------------------------------
  UNION ALL
  SELECT 'HIST-01', 'migration_history', 'Supabase CLI migration history', 'informational',
    CASE WHEN d.history IS NULL THEN 'UNKNOWN'
         WHEN (xpath('/row/recent/text()', d.history))[1]::text = '7' THEN 'PASS'
         ELSE 'WARN' END,
    'versions 056 to 062 recorded; the schema checks above decide',
    CASE WHEN d.history IS NULL THEN 'not evaluated: ' || d.history_blocked
         ELSE (xpath('/row/total/text()', d.history))[1]::text || ' recorded version(s); '
           || (xpath('/row/recent/text()', d.history))[1]::text || ' of the 7 versions 056 to 062' END,
    'Migrations run in the SQL editor are not recorded here, and a recorded version does not prove its objects still exist.'
  FROM dynamic d

  -- Limits of this check ---------------------------------------------------------------
  UNION ALL
  SELECT 'LIM-01', 'limits', 'Runtime authorization', 'informational', 'UNKNOWN',
    'policies behave as intended for each role',
    'not testable from catalog metadata',
    'Catalog checks compare structure only. Verify access rules with real requests in a non-production project.'

  UNION ALL
  SELECT 'LIM-02', 'limits', 'PostgREST schema cache', 'informational', 'UNKNOWN',
    'the API sees the current schema',
    'not visible from SQL',
    'After schema changes the API may need a schema reload. This script does not send one.'

  UNION ALL
  SELECT 'LIM-03', 'limits', 'Realtime: "Allow public access"', 'informational', 'UNKNOWN',
    'off, once no tab uses the application from before 073',
    'not visible from SQL',
    'Dashboard > Realtime > Settings. See docs/realtime-access.md.'
)

SELECT check_id, category, check_name, requirement, status, expected, actual, recommendation
FROM (
  -- Only required checks decide the overall status: FAIL, then UNKNOWN, then WARN.
  SELECT 0 AS sort, 'SUM-00' AS check_id, 'summary' AS category,
         'Overall result of the required checks' AS check_name, 'summary' AS requirement,
         CASE WHEN count(*) FILTER (WHERE requirement = 'required' AND status = 'FAIL') > 0 THEN 'FAIL'
              WHEN count(*) FILTER (WHERE requirement = 'required' AND status = 'UNKNOWN') > 0 THEN 'UNKNOWN'
              WHEN count(*) FILTER (WHERE requirement = 'required' AND status = 'WARN') > 0 THEN 'WARN'
              ELSE 'PASS' END AS status,
         'every required check PASS (this covers the schema requirements checked here, not full production readiness)' AS expected,
         'required: '
           || count(*) FILTER (WHERE requirement = 'required' AND status = 'PASS') || ' PASS, '
           || count(*) FILTER (WHERE requirement = 'required' AND status = 'FAIL') || ' FAIL, '
           || count(*) FILTER (WHERE requirement = 'required' AND status = 'WARN') || ' WARN, '
           || count(*) FILTER (WHERE requirement = 'required' AND status = 'UNKNOWN') || ' UNKNOWN; informational: '
           || count(*) FILTER (WHERE requirement = 'informational' AND status = 'PASS') || ' PASS, '
           || count(*) FILTER (WHERE requirement = 'informational' AND status = 'WARN') || ' WARN, '
           || count(*) FILTER (WHERE requirement = 'informational' AND status = 'UNKNOWN') || ' UNKNOWN' AS actual,
         'Resolve every required FAIL and UNKNOWN before deploying code that depends on them. Review each WARN.' AS recommendation
  FROM checks
  UNION ALL
  SELECT 1 + array_position(ARRAY[
           'environment', 'tables', 'columns', 'keys', 'foreign_keys', 'review_phase', 'constraints',
           'carryover', 'moderator', 'presence', 'rls', 'policies', 'functions', 'triggers',
           'privileges', 'realtime', 'storage', 'migration_history', 'limits'], category),
         check_id, category, check_name, requirement, status, expected, actual, recommendation
  FROM checks
) results
ORDER BY sort, check_id;
