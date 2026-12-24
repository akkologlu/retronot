-- ============================================================================
-- 987_membership_preflight.sql
--
-- Read-only look at a database before and after migration 074. One SELECT. It
-- returns names of database objects and numbers: no names of people, no texts, no
-- addresses, no ids. See docs/database-readiness.md, section 16.
--
-- Q-00 is the answer:
--   GO         : 074 can run now
--   WAIT       : nothing is wrong, but somebody is saving; run this again
--   LOOK       : 074 would work, but somebody would lose access; a person decides
--   STOP       : a rule, function or trigger is not as the migrations create it;
--                details names them; do not run 074
--   IN PLACE   : 074 is there, completely
--   UNDONE     : 074 was undone with rollback_074; it can run again
-- ============================================================================
WITH
tables (tbl) AS (
  VALUES ('users'), ('teams'), ('team_members'), ('retros'), ('retro_participants'), ('retro_presence'), ('retro_cards'),
         ('retro_groups'), ('retro_votes'), ('action_items'), ('invite_links'), ('team_departures')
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
  SELECT 'function ' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')', md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')))
  FROM pg_proc p WHERE p.pronamespace = to_regnamespace('public')
  UNION ALL
  SELECT 'row level security on ' || t.tbl, c.relrowsecurity::text FROM tables t JOIN pg_class c ON c.oid = to_regclass('public.' || t.tbl)
  UNION ALL
  SELECT 'entry of a participant is deleted: ' || t.tbl, 'on_delete=' || k.confdeltype::text
  FROM tables t JOIN pg_constraint k ON k.conrelid = to_regclass('public.' || t.tbl) AND k.contype = 'f' AND k.confrelid = to_regclass('public.retro_participants')
  UNION ALL
  SELECT 'profile columns ' || o.rolname || ' can change', coalesce(string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C"), 'none')
  FROM pg_roles o LEFT JOIN pg_attribute a ON a.attrelid = to_regclass('public.users') AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(o.oid, a.attrelid, a.attnum, 'UPDATE')
  WHERE o.rolname IN ('anon', 'authenticated') GROUP BY o.rolname
),
-- As before 074, as after it, and as after rollback_074 where that differs from after.
-- NULL in the first two: not there. Two fingerprints: both are known.
expected (object, before, after, undone) AS (
  VALUES
    ('entry of a participant is deleted: retro_cards', 'on_delete=c', 'on_delete=n', NULL),
    ('entry of a participant is deleted: retro_votes', 'on_delete=c', 'on_delete=n', NULL),
    ('function board_cards(uuid)', 'bd3c024d016119f0b45dc7febdf03dbd', 'a7243d1ca7351931a3b84313e76a8503', NULL),
    ('function can_create_retro(uuid)', '0e46344b51aeed352184955d3fc0ed28', '0e46344b51aeed352184955d3fc0ed28', NULL),
    ('function can_view_participants(uuid)', '5c231b453ba3fabf1bc1e684e9081a5f', 'f2d84a5518a1ca923b3047a93dc01b3e', NULL),
    ('function can_view_retro(uuid)', '891b00fba07d87e7b7498c667193714f', '80fe2dbd135add26758638f1951e9309', NULL),
    ('function check_retro_access(uuid)', '0f9c14acb4b7f780f3b85b95c61ba2be', '8836bf6a478a0b00ba926f8c43aac6b5', '0f9c14acb4b7f780f3b85b95c61ba2be'),
    ('function claim_moderator(uuid)', '1c54459e695cdc7fd44f9df72adf5df1', '04d509861ff5afc7f98f8a2d2341a128', NULL),
    ('function cleanup_retro_participants_on_leave()', 'c24fab5120e2a3cca05c071d8752a403', '3c737333cd0e272de3483ec9a46ff51e', NULL),
    ('function dissolve_group_if_empty(uuid)', '3bee50b8606b07a4d500bbe0c1df6afd 785acee21bcc11276273b76c51ec8bd8', '498a720903b7aa7eeb84bf0efcadfcd1', NULL),
    ('function guard_action_item_resolution()', '86231eb9c887873604e9955bdfe4b3ba', '86231eb9c887873604e9955bdfe4b3ba', NULL),
    ('function guard_action_review()', '733b55c47c38ce4382e6ca14748c1849', '733b55c47c38ce4382e6ca14748c1849', NULL),
    ('function guard_moderator_id()', '190e6d87f4c2b05a1363b3a416dbfe7e', '190e6d87f4c2b05a1363b3a416dbfe7e', NULL),
    ('function guard_new_invite()', NULL, 'cba21b57907ed019059e40bf4d529f96', 'gone'),
    ('function guard_new_retro()', NULL, '6ef05e74d489998c02aac49bf0e126b4', 'gone'),
    ('function guard_retro_changes()', '405bbddc773e0acf5dbde90dc1a230d5', '405bbddc773e0acf5dbde90dc1a230d5', NULL),
    ('function guard_votes()', '632dea818d1b870a6445947e181ff814', '632dea818d1b870a6445947e181ff814', NULL),
    ('function hold_my_membership(uuid)', NULL, '5bd0169bfcb1593c6cc4e2825eccc8cd', NULL),
    ('function invite_admits(text, uuid)', NULL, 'a2163b8ac9efe0a2c5ed1e6ba0fe4407', 'gone'),
    ('function invite_team_name(text)', '6ae7e8006ab005bcf119ad5ff7fb05db', 'bfbb7731ede5b715343c63dfefdab0d9', '6ae7e8006ab005bcf119ad5ff7fb05db'),
    ('function is_team_member(uuid)', 'ffc4f2b9bee88698fe56baa2f402ee87', 'ffc4f2b9bee88698fe56baa2f402ee87', NULL),
    ('function is_team_owner(uuid)', '4ea508f1db02899610e38a62ba0cf739', '4ea508f1db02899610e38a62ba0cf739', NULL),
    ('function join_team_via_invite(text)', '8ef1e39970b06416f8f0216cdbc893d9', 'cfa2b517c9496804cc7c95cde7d183a3', '8ef1e39970b06416f8f0216cdbc893d9'),
    ('function join_team_via_retro(uuid)', '81ee8648875b7a99d9f690aae73dd748', '15ac4e4786ed333a18ae7e4b004b5c19', '81ee8648875b7a99d9f690aae73dd748'),
    ('function mark_participant_away(uuid)', '88b03e7af6b64b010392a0c10f96a3b9', '88b03e7af6b64b010392a0c10f96a3b9', NULL),
    ('function my_open_retro_ids()', 'ca7d26ac2376c06b9897f41d681f0f2b', 'ccbb883ee8ddf60fab48e507172df1a6', 'fcf1315aad378328c8bddfef1882a975'),
    ('function my_participant_ids()', 'c1400326cbc1ace6c6cacaa377e07e3d', '99dcb578e328d8acd0589d6d80383044', 'edd6c40fb43ebb01f14cba3931b7e2aa'),
    ('function my_retro_ids()', '9bf1e2be7a8beb2584c728d87afd9a27', '15bf1eca8a646d3e63429aef0258f198', '1297677a78909dbe426fa679eb6b81cb'),
    ('function my_team_retro_ids()', 'f49aa2970d1834b95b78f7187e1b7fbf', 'f49aa2970d1834b95b78f7187e1b7fbf', NULL),
    ('function protect_card_owner()', 'a87cc53204dc6b302dcf5c6a111f471a', 'a87cc53204dc6b302dcf5c6a111f471a', NULL),
    ('function retro_link_admits(uuid, uuid)', NULL, '261b01f8a24c713248e114d6d51bbce2', 'gone'),
    ('function still_takes_part(uuid, uuid)', NULL, '445adbcc448b72c46bb6428e544a7b86', '26919472c4efdc079059c6767ca7b0e2'),
    ('function takes_part_in_retro(uuid, uuid)', NULL, 'e5329e011f3e8ffbf87a9bb49c8afb26', '73dc024b906adae3a6598e77c40151f6'),
    ('function touch_participant(uuid)', '8923a755dac0dbea91b8b4d9b3092c73', '4107ac1061e7ec4d9bf3b2e1236cbe13', NULL),
    ('function transfer_moderator(uuid, uuid)', '3d2f2fd2f83a0274215ec45d7240f5c0', 'a223372a7d2b971b064ee3216326685b', NULL),
    ('function voting_is_open(uuid, uuid, uuid)', '96269dcb18bb478508ee21425446cb50', 'f8438d9b9695318fc5f1c933e3306545', NULL),
    ('profile columns anon can change', 'avatar_url,created_at,email,full_name,id', 'none', 'avatar_url,created_at,email,full_name,id'),
    ('profile columns authenticated can change', 'avatar_url,created_at,email,full_name,id', 'avatar_url,full_name', 'avatar_url,created_at,email,full_name,id'),
    ('row level security on action_items', 'true', 'true', NULL),
    ('row level security on invite_links', 'true', 'true', NULL),
    ('row level security on retro_cards', 'true', 'true', NULL),
    ('row level security on retro_groups', 'true', 'true', NULL),
    ('row level security on retro_participants', 'true', 'true', NULL),
    ('row level security on retro_presence', 'true', 'true', NULL),
    ('row level security on retro_votes', 'true', 'true', NULL),
    ('row level security on retros', 'true', 'true', NULL),
    ('row level security on team_departures', NULL, 'true', NULL),
    ('row level security on team_members', 'true', 'true', NULL),
    ('row level security on teams', 'true', 'true', NULL),
    ('row level security on users', 'true', 'true', NULL),
    ('rule action_items: Moderators can create action items', 'a2a775649130623cdfd4f94755c584e4', 'a2a775649130623cdfd4f94755c584e4', NULL),
    ('rule action_items: Moderators can delete action items', '3d7e20e5c22442712709adec04f91488', '3d7e20e5c22442712709adec04f91488', NULL),
    ('rule action_items: Participants can update action items', 'e8fd099f78ca7c942208f3562bebc35b', 'e8fd099f78ca7c942208f3562bebc35b', NULL),
    ('rule action_items: Participants can view action items', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule action_items: Team members can update action items', 'e8d0132a9e8ec82d53ef049e079c2488', 'e8d0132a9e8ec82d53ef049e079c2488', NULL),
    ('rule action_items: Team members can view action items', '78333731dabf233ba3c105295dac5d24', '78333731dabf233ba3c105295dac5d24', NULL),
    ('rule invite_links: Team members can create invite links', '4a4d906ca44407e829a5040bf9f9a3f6', '4a4d906ca44407e829a5040bf9f9a3f6', NULL),
    ('rule invite_links: Team members can view invite links', '88204719b7cb5751a8ca042c9cb70913', '88204719b7cb5751a8ca042c9cb70913', NULL),
    ('rule retro_cards: Author can reveal card', '2c0a7f8bc25bebe2c95b6b8d49a6bd6f', '07b3fab6882f4f650a79818e17c20c19', NULL),
    ('rule retro_cards: Authors can delete own cards', 'b95e2bb3f80df6ce42443410902cd27e', '073b9442ca329a401b4b529ec6bcb910', NULL),
    ('rule retro_cards: Participants can create cards', '4a11bf81bb4fd1d1d6a18092cab63548', '4a11bf81bb4fd1d1d6a18092cab63548', NULL),
    ('rule retro_cards: Participants can update any card', '60f1f5c1e211ab50bc84d04194d082c9', '60f1f5c1e211ab50bc84d04194d082c9', NULL),
    ('rule retro_cards: Participants can view cards', 'd60349325607955ae54e0df3bddfd4ed', 'd60349325607955ae54e0df3bddfd4ed', NULL),
    ('rule retro_cards: Team members can view cards', 'a9897b0d8a76e3432bb09025e6ecfa08', 'a9897b0d8a76e3432bb09025e6ecfa08', NULL),
    ('rule retro_groups: Participants can create groups', 'e83d416bbd4a794c522c624c2b625059', 'e83d416bbd4a794c522c624c2b625059', NULL),
    ('rule retro_groups: Participants can delete groups', '97227ad35e14988a165d2e401ac724b3', '97227ad35e14988a165d2e401ac724b3', NULL),
    ('rule retro_groups: Participants can update groups', '08a8c46a4eb99d696e4e32fd48ee8db3', '08a8c46a4eb99d696e4e32fd48ee8db3', NULL),
    ('rule retro_groups: Participants can view groups', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule retro_participants: Users can insert participants', '0374fc1563fe5e60a821e7dfe261e21e', 'eb98e281401fc1d2c429f0748e66029e', '0374fc1563fe5e60a821e7dfe261e21e'),
    ('rule retro_participants: Users can view participants', '502234ce859cd5c358ff77343e7f8e04', '502234ce859cd5c358ff77343e7f8e04', NULL),
    ('rule retro_votes: Participants can retract votes', '9fed54d03f22d21701406620c033c12d', '9fed54d03f22d21701406620c033c12d', NULL),
    ('rule retro_votes: Participants can view votes', 'edba277e3220498bccfebe61ab4526b8', 'edba277e3220498bccfebe61ab4526b8', NULL),
    ('rule retro_votes: Participants can vote', 'f42d39069388566e4e1a0f793ca9693e', 'f42d39069388566e4e1a0f793ca9693e', NULL),
    ('rule retros: Retro participants can view retro', '4537aa7c877ddf11f9231b5215ce4ab7', '4537aa7c877ddf11f9231b5215ce4ab7', NULL),
    ('rule retros: Team members can update retros', '92d10b2a2dff2c9ef518784076f22159', '92d10b2a2dff2c9ef518784076f22159', NULL),
    ('rule retros: Team members can view retros', '50e96f236a3ea5b8af9c8f2b8f30baa1', '50e96f236a3ea5b8af9c8f2b8f30baa1', NULL),
    ('rule retros: Users can create retros for their teams', 'baef251b534f9004a2798929ed41cfb6', 'baef251b534f9004a2798929ed41cfb6', NULL),
    ('rule retros: Users can view accessible retros', 'e3ec27a65d32c5b7ac98f3ac7866da7a', 'e3ec27a65d32c5b7ac98f3ac7866da7a', NULL),
    ('rule team_members: Members can leave team', '013efefb3637ea36d5d513ba027760b3', '013efefb3637ea36d5d513ba027760b3', NULL),
    ('rule team_members: Members can view team members', '7257660cc3c8e56ad009b56b41f3bac7', '7257660cc3c8e56ad009b56b41f3bac7', NULL),
    ('rule team_members: Owners can add members', 'f5dcfb9e3b43b36f93d5a200f9ec1ca4', '4e2f928129bff9c9259aa34f863ae143', 'f5dcfb9e3b43b36f93d5a200f9ec1ca4'),
    ('rule team_members: Owners can remove members', '08e4b590234dc6606da719a797c4a557', '9e5722ba1f312f56e36197072377daef', '08e4b590234dc6606da719a797c4a557'),
    ('rule teams: Members and owners can view teams', '07685c0415d11ebe2cf86afa21d56f12', '07685c0415d11ebe2cf86afa21d56f12', NULL),
    ('rule teams: Owners can update teams', 'b7a0268ba15eae4c4dd89fe7f7e34703', 'b7a0268ba15eae4c4dd89fe7f7e34703', NULL),
    ('rule teams: Users can create teams', 'c0f18a359eb376e8be80140c2879ca6a', 'c0f18a359eb376e8be80140c2879ca6a', NULL),
    ('rule users: Users can update own profile', 'e18f5903e4b0f4db5154db7bcda40080', 'e18f5903e4b0f4db5154db7bcda40080', NULL),
    ('rule users: Users can view teammates profiles', '2f277fa5bbf2c01aeb9c46bd30ec41c5', '2f277fa5bbf2c01aeb9c46bd30ec41c5', NULL),
    ('trigger action_items: guard_action_item_resolution', '102e228ea8c2bb24dc1ceea0d108da16', '102e228ea8c2bb24dc1ceea0d108da16', NULL),
    ('trigger invite_links: guard_new_invite', NULL, '892cd4bd619ef4328eed5b5d854dbc9f', 'gone'),
    ('trigger retro_cards: no_content_overwrite', '4d884835f1f115511264d62048e304b0', '4d884835f1f115511264d62048e304b0', NULL),
    ('trigger retro_cards: no_unreveal', '121c6a2700b114fb135e6ae145083718', '121c6a2700b114fb135e6ae145083718', NULL),
    ('trigger retro_cards: on_group_dissolution', '43c2c064530fd1f39a705d01fb7c408b', '43c2c064530fd1f39a705d01fb7c408b', NULL),
    ('trigger retro_cards: protect_card_owner', 'dd1a11dedcc60eba6d224b1747d2f20e', 'dd1a11dedcc60eba6d224b1747d2f20e', NULL),
    ('trigger retro_votes: a_guard_votes', '0f11b33e8116d056b8616593e587d9d2', '0f11b33e8116d056b8616593e587d9d2', NULL),
    ('trigger retro_votes: enforce_vote_limit', 'c43b2910a97d7bad136069d546ba3125', 'c43b2910a97d7bad136069d546ba3125', NULL),
    ('trigger retros: guard_action_review', 'ec6af7ea28c8fa58df83adc226266d2b', 'ec6af7ea28c8fa58df83adc226266d2b', NULL),
    ('trigger retros: guard_moderator_id', '50ee50b10168a954f0653a3b53eb785d', '50ee50b10168a954f0653a3b53eb785d', NULL),
    ('trigger retros: guard_new_retro', NULL, 'c318d136a69798eeefde960a74a6f898', 'gone'),
    ('trigger retros: guard_retro_changes', '3476c654146e21177d8537f270f20178', '3476c654146e21177d8537f270f20178', NULL),
    ('trigger team_members: trg_cleanup_retro_participants_on_leave', 'be06e88626d6dda5ddccf7b23f143a3d', 'be06e88626d6dda5ddccf7b23f143a3d', NULL)
),
-- Production is older than the migrations and differs from them here. Looked at on
-- 2026-12-24: none of it matters to 074. NULL: the rule is not there, and "Team
-- members can update action items" covers it.
known_differences (object, state) AS (
  VALUES
    ('rule action_items: Participants can update action items', NULL),
    ('rule teams: Owners can delete teams', '6ae77cfccc35f80b063cac8e6d589c01'),
    ('rule users: Users can insert own profile', '61de58c6c5b541dcd6b61710f0d17ca8')
),
compared AS (
  SELECT e.object, e.before IS DISTINCT FROM e.after AS changes,
    coalesce(f.state = ANY (string_to_array(e.before, ' ')), e.before IS NULL AND f.state IS NULL) AS as_before,
    f.state IS NOT DISTINCT FROM e.after AS as_after,
    CASE WHEN e.undone IS NULL THEN f.state IS NOT DISTINCT FROM e.after ELSE coalesce(f.state, 'gone') = e.undone END AS as_undone
  FROM expected e LEFT JOIN facts f ON f.object = e.object
  WHERE f.object IS NOT NULL OR NOT EXISTS (SELECT 1 FROM known_differences k WHERE k.object = e.object AND k.state IS NULL)
),
-- Rules add up, and a trigger can do anything: one that is not known counts as much as one that is wrong.
unknown_objects AS (
  SELECT f.object FROM facts f
  WHERE NOT EXISTS (SELECT 1 FROM expected e WHERE e.object = f.object)
    AND NOT EXISTS (SELECT 1 FROM known_differences k WHERE k.object = f.object AND k.state = f.state)
    AND (f.object NOT LIKE 'function %'
      -- Of the functions only those that could still take an entry alone for access.
      OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = to_regnamespace('public') AND p.prosecdef
                 AND f.object = 'function ' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')'
                 AND p.prosrc ILIKE '%retro_participants%'))
),
state AS (
  SELECT bool_and(as_before) AS before, bool_and(as_after) AS after, bool_and(as_undone) AS undone,
    string_agg(object, '; ' ORDER BY object) FILTER (WHERE NOT as_before AND NOT as_after AND NOT as_undone) AS wrong,
    count(*) FILTER (WHERE changes AND as_after) AS there, count(*) FILTER (WHERE changes) AS parts
  FROM compared
),
-- People, as numbers ----------------------------------------------------------
entries AS (
  SELECT rp.user_id, r.team_id, r.phase IS DISTINCT FROM 'summary' AND r.archived_at IS NULL AS running
  FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id IS NOT NULL AND r.team_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id)
),
traces AS (
  SELECT r.team_id, x.user_id FROM public.retros r CROSS JOIN LATERAL (VALUES (r.created_by), (r.moderator_id)) x (user_id)
  UNION SELECT team_id, user_id FROM entries
  UNION SELECT r.team_id, c.author_id FROM public.retro_cards c JOIN public.retros r ON r.id = c.retro_id
  UNION SELECT r.team_id, x.user_id FROM public.action_items a JOIN public.retros r ON r.id = a.retro_id CROSS JOIN LATERAL (VALUES (a.created_by), (a.assigned_to_user_id)) x (user_id)
  UNION SELECT team_id, created_by FROM public.invite_links
  UNION SELECT team_id, created_by FROM public.retro_templates
),
busy AS (
  SELECT count(*) AS n FROM pg_stat_activity a
  WHERE a.pid <> pg_backend_pid() AND a.datname = current_database() AND a.backend_type = 'client backend'
    AND a.xact_start < now() - interval '3 seconds' AND a.state <> 'idle'
),
numbers (id, what, n) AS (
  SELECT 'I-01', 'people with an entry in a retro of a team they are not in; 074 ends their access', (SELECT count(DISTINCT (user_id, team_id)) FROM entries)
  UNION ALL SELECT 'I-02', 'of these, in a retro that is still running', (SELECT count(DISTINCT (user_id, team_id)) FROM entries WHERE running)
  UNION ALL SELECT 'I-03', 'people who were active in a team and are not in it; without a recorded departure they need an invitation to come back',
    (SELECT count(*) FROM traces t WHERE t.team_id IS NOT NULL AND t.user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = t.team_id AND m.user_id = t.user_id))
  UNION ALL SELECT 'I-04', 'owners who are not a member of their own team', (SELECT count(*) FROM public.teams t
      WHERE NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = t.id AND m.user_id = t.owner_id))
  UNION ALL SELECT 'I-05', 'invitations that work now', (SELECT count(*) FROM public.invite_links WHERE expires_at IS NULL OR expires_at > now())
  UNION ALL SELECT 'I-06', 'of these, not made by the application: without an end, longer than a day, or dated in the future; 074 stops them',
    (SELECT count(*) FROM public.invite_links WHERE (expires_at IS NULL OR expires_at > now())
      AND (expires_at <= created_at + interval '25 hours' AND created_at <= now()) IS NOT TRUE)
  UNION ALL SELECT 'I-07', 'retros that are not finished or archived', (SELECT count(*) FROM public.retros WHERE phase IS DISTINCT FROM 'summary' AND archived_at IS NULL)
  UNION ALL SELECT 'I-08', 'entries of guests, which have no account; 074 leaves them as they are', (SELECT count(*) FROM public.retro_participants WHERE user_id IS NULL)
),
verdict AS (
  SELECT CASE
    WHEN (SELECT count(*) FROM unknown_objects) > 0 THEN 'STOP'
    WHEN s.after THEN 'IN PLACE'
    WHEN s.undone THEN 'UNDONE'
    WHEN NOT s.before THEN 'STOP'
    WHEN current_setting('TimeZone') <> 'UTC' AND current_setting('TimeZone') <> 'Etc/UTC' THEN 'STOP'
    WHEN (SELECT n FROM busy) > 0 THEN 'WAIT'
    WHEN (SELECT n FROM numbers WHERE id = 'I-01') > 0 THEN 'LOOK'
    ELSE 'GO' END AS status
  FROM state s
)
SELECT check_id, status, what, details FROM (
  SELECT 'Q-00' AS check_id, v.status, 'migration 074' AS what, s.there || ' of ' || s.parts || ' parts are there' AS details FROM verdict v, state s
  UNION ALL
  SELECT 'Q-01', CASE WHEN s.wrong IS NULL AND (s.before OR s.after OR s.undone) THEN 'ok' ELSE 'unexpected' END,
    'rules, functions, triggers and grants as the migrations create them',
    coalesce(s.wrong, CASE WHEN s.before THEN 'as before 074' WHEN s.after THEN 'as after 074' WHEN s.undone THEN 'as after rollback_074'
      ELSE 'a mixture: ' || (SELECT string_agg(object, '; ' ORDER BY object) FROM compared WHERE changes AND as_after) || ' already there' END) FROM state s
  UNION ALL
  SELECT 'Q-02', CASE WHEN count(*) = 0 THEN 'ok' ELSE 'unexpected' END, 'rules, triggers and functions that no migration creates',
    coalesce(string_agg(object, '; ' ORDER BY object), 'none') FROM unknown_objects
  UNION ALL
  SELECT 'Q-03', CASE WHEN n = 0 THEN 'ok' ELSE 'wait' END, 'transactions open for more than 3 seconds', n::text FROM busy
  UNION ALL
  -- The time of an invitation is compared with the time of a removal.
  SELECT 'Q-04', CASE WHEN current_setting('TimeZone') IN ('UTC', 'Etc/UTC') THEN 'ok' ELSE 'unexpected' END, 'time zone', current_setting('TimeZone')
  UNION ALL
  SELECT id, CASE WHEN id = 'I-01' AND n > 0 AND v.status = 'LOOK' THEN 'look' ELSE 'info' END, what, n::text FROM numbers, verdict v
) x ORDER BY check_id LIKE 'I%', check_id;
