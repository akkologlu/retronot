-- Who belongs to a team decides what they can open, and leaving a team no longer
-- deletes what a retrospective remembers.
--
-- 1. Leaving keeps everything: cards, votes, groups, and the entry that says who
--    took part. Until now that entry was deleted, and older cards and all votes
--    went with it, also in finished retros.
-- 2. In return an entry alone opens nothing. Every rule that asks "does this
--    person take part?" now also asks whether they are in the team today.
--    Retros without a team have only the entry to go by, as before.
-- 3. team_departures records who left and who was removed. A retro link adds
--    people to the team only while the retro is running, and never somebody who
--    was removed: they need an invitation made after that.
-- 4. Nobody is added to a team or a retro by somebody else, and retros and
--    invitations are created in one's own name.
--
-- Changes no existing row. People who left before this migration were not
-- recorded, and what was deleted with them cannot be brought back; see
-- retro_link_admits() for how they are treated.
--
-- Needs 064, 068, 069 and 070. Works with the application from before it. Safe to
-- repeat. Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
-- Before: supabase/checks/987_membership_preflight.sql
-- Undo:   supabase/operations/rollback_074_membership.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_others text;
BEGIN
  IF to_regprocedure('public.my_retro_ids()') IS NULL OR to_regprocedure('public.my_open_retro_ids()') IS NULL
     OR to_regprocedure('public.voting_is_open(uuid, uuid, uuid)') IS NULL
     OR to_regprocedure('public.board_cards(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: the schema this migration builds on is not complete';
  END IF;
  -- Rules add up: one that is not known here could let people in again.
  SELECT string_agg(format('%s: %s', p.polrelid::regclass, p.polname), ', ' ORDER BY p.polname) INTO v_others
  FROM pg_policy p
  WHERE p.polrelid IN ('public.team_members'::regclass, 'public.retro_participants'::regclass,
                       'public.invite_links'::regclass, 'public.users'::regclass)
    AND p.polname NOT IN (
      'Members can leave team', 'Owners can remove members', 'Owners can add members', 'Members can view team members',
      'Users can insert participants', 'Users can view participants',
      'Team members can create invite links', 'Team members can view invite links',
      'Users can view teammates profiles', 'Users can update own profile',
      -- Only in production, from before the migrations. Harmless: every account gets its
      -- profile when it is created, and nobody can delete theirs.
      'Users can insert own profile');
  IF v_others IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was changed: there are rules this migration does not know: %', v_others;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Who left
-- ---------------------------------------------------------------------------

-- One row for each person and team: their last departure, and the last time
-- somebody else removed them. Equal means that the last departure was a removal.
-- Only the functions below use it; nobody can read it through the API.
CREATE TABLE IF NOT EXISTS public.team_departures (
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  left_at timestamptz NOT NULL,
  removed_at timestamptz,
  PRIMARY KEY (team_id, user_id)
);
ALTER TABLE public.team_departures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_departures FROM PUBLIC, anon, authenticated;

-- Runs whenever a membership ends (trigger of 046, which kept its name).
CREATE OR REPLACE FUNCTION public.cleanup_retro_participants_on_leave()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Somebody else can take over as moderator at once.
  DELETE FROM public.retro_presence p
  USING public.retros r
  WHERE p.retro_id = r.id AND r.team_id = OLD.team_id AND p.user_id = OLD.user_id;

  -- Without a signed-in person, for instance in the SQL editor, it counts as a removal.
  -- The team or the account may be going away altogether: then there is nothing to record.
  INSERT INTO public.team_departures AS d (team_id, user_id, left_at, removed_at)
  SELECT OLD.team_id, OLD.user_id, x.at, CASE WHEN auth.uid() IS DISTINCT FROM OLD.user_id THEN x.at END
  FROM (SELECT clock_timestamp() AS at) x
  WHERE EXISTS (SELECT 1 FROM public.teams t WHERE t.id = OLD.team_id)
    AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.user_id)
  ON CONFLICT (team_id, user_id) DO UPDATE
    SET left_at = EXCLUDED.left_at, removed_at = COALESCE(EXCLUDED.removed_at, d.removed_at);

  RETURN OLD;
END;
$$;

-- If an entry is ever deleted by hand, its cards and votes stay.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT k.conrelid::regclass AS tbl, k.conname FROM pg_constraint k
    WHERE k.contype = 'f' AND k.confrelid = 'public.retro_participants'::regclass AND k.confdeltype <> 'n'
      AND k.conrelid IN ('public.retro_votes'::regclass, 'public.retro_cards'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I FOREIGN KEY (participant_id)
      REFERENCES public.retro_participants(id) ON DELETE SET NULL', c.tbl, c.conname, c.conname);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Taking part: an entry, and being in the team today
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.takes_part_in_retro(p_retro_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
    WHERE rp.retro_id = p_retro_id AND rp.user_id = p_user_id
      AND (r.team_id IS NULL
        OR EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id)))
$$;

-- The same two questions for requests that change something. The answer holds until
-- the request is saved: the membership is locked, so a removal waits for the
-- request, and the request waits for a removal that is being saved. Requests do not
-- wait for each other. Always after the lock on the retro, never before it.
CREATE OR REPLACE FUNCTION public.hold_my_membership(p_team_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.team_members m WHERE m.team_id = p_team_id AND m.user_id = auth.uid() FOR KEY SHARE;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.still_takes_part(p_retro_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_team_id uuid;
BEGIN
  SELECT r.team_id INTO v_team_id
  FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.retro_id = p_retro_id AND rp.user_id = p_user_id;
  IF NOT FOUND OR v_team_id IS NULL THEN
    RETURN FOUND;
  END IF;
  PERFORM 1 FROM public.team_members m WHERE m.team_id = v_team_id AND m.user_id = p_user_id FOR KEY SHARE;
  RETURN FOUND;
END;
$$;

-- The same question for all retros of the caller at once (064, 070). The rules of
-- the tables and of the live channel (073) ask these.
CREATE OR REPLACE FUNCTION public.my_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rp.retro_id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid())
    AND (r.team_id IS NULL
      OR EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id))
$$;

CREATE OR REPLACE FUNCTION public.my_participant_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rp.id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid())
    AND (r.team_id IS NULL
      OR EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id))
$$;

CREATE OR REPLACE FUNCTION public.my_open_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT r.id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid()) AND r.team_id IS NULL AND r.phase IN ('group', 'vote', 'discuss', 'summary')
  UNION ALL
  SELECT r.id FROM public.team_members tm JOIN public.retros r ON r.team_id = tm.team_id
  WHERE tm.user_id = (SELECT auth.uid()) AND r.phase IN ('group', 'vote', 'discuss', 'summary')
$$;

CREATE OR REPLACE FUNCTION public.can_view_retro(r_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN EXISTS (
      SELECT 1 FROM public.retros r JOIN public.team_members m ON m.team_id = r.team_id
      WHERE r.id = r_id AND m.user_id = auth.uid())
    OR public.takes_part_in_retro(r_id, auth.uid());
END;
$$;

CREATE OR REPLACE FUNCTION public.can_view_participants(r_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN public.can_view_retro(r_id);
END;
$$;

-- As in 069, except for "takes_part".
CREATE OR REPLACE FUNCTION public.board_cards(p_retro_id uuid)
RETURNS TABLE (id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid,
               author_id uuid, author_revealed boolean, created_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.retro_id,
    CASE WHEN r.texts_are_open OR c.author_id = r.caller THEN c.content ELSE '' END,
    c.column_name, c.group_id,
    CASE WHEN c.author_revealed OR c.author_id = r.caller THEN c.participant_id END,
    CASE WHEN c.author_revealed OR c.author_id = r.caller THEN c.author_id END,
    c.author_revealed, c.created_at
  FROM (
    SELECT x.id, auth.uid() AS caller, x.phase IN ('group', 'vote', 'discuss', 'summary') AS texts_are_open,
      public.takes_part_in_retro(x.id, auth.uid()) AS takes_part,
      EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = x.team_id AND m.user_id = auth.uid()) AS in_team
    FROM public.retros x
    WHERE x.id = p_retro_id
  ) r
  JOIN public.retro_cards c ON c.retro_id = r.id
  WHERE r.takes_part OR (r.in_team AND r.texts_are_open)
$$;

-- As in 068, except for who takes part.
CREATE OR REPLACE FUNCTION public.voting_is_open(p_retro_id uuid, p_participant_id uuid, p_card_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- FOR SHARE: waits for a phase change that is being saved, and that change
  -- waits for this vote, so no vote is saved after voting has ended.
  PERFORM 1 FROM public.retros r
  WHERE r.id = p_retro_id AND r.phase = 'vote' AND r.archived_at IS NULL
    AND public.takes_part_in_retro(p_retro_id, auth.uid())
    AND EXISTS (SELECT 1 FROM public.retro_participants p
                WHERE p.id = p_participant_id AND p.retro_id = p_retro_id AND p.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM public.retro_cards c WHERE c.id = p_card_id AND c.retro_id = p_retro_id)
  FOR SHARE OF r;
  -- Asked again: the membership may have ended while this waited.
  IF NOT FOUND OR NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RETURN false;
  END IF;

  -- The votes of one participant wait for each other here, those of different
  -- participants do not. After the retro, like everything that deletes one.
  PERFORM 1 FROM public.retro_participants WHERE id = p_participant_id FOR NO KEY UPDATE;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.touch_participant(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Otherwise a removed moderator could look present and keep others from taking over.
  IF NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RETURN;
  END IF;

  INSERT INTO public.retro_presence (retro_id, user_id, last_seen_at)
  VALUES (p_retro_id, auth.uid(), now())
  ON CONFLICT (retro_id, user_id) DO UPDATE SET last_seen_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_moderator(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moderator uuid;
  v_over boolean;
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Not a participant';
  END IF;

  SELECT COALESCE(moderator_id, created_by), phase = 'summary' OR archived_at IS NOT NULL
  INTO v_moderator, v_over
  FROM public.retros
  WHERE id = p_retro_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  -- Asked again: the membership may have ended while this waited for the retro.
  IF NOT public.still_takes_part(p_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Not a participant';
  END IF;

  IF v_moderator = auth.uid() THEN
    RETURN;
  END IF;

  IF v_over THEN
    RAISE EXCEPTION 'This retro is finished or archived';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.retro_presence
    WHERE retro_id = p_retro_id
      AND user_id = v_moderator
      AND last_seen_at > now() - interval '90 seconds'
  ) THEN
    RAISE EXCEPTION 'A moderator is already active';
  END IF;

  UPDATE public.retros SET moderator_id = auth.uid() WHERE id = p_retro_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.transfer_moderator(p_retro_id uuid, p_new_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moderator uuid;
  v_over boolean;
  v_team_id uuid;
BEGIN
  SELECT COALESCE(moderator_id, created_by), phase = 'summary' OR archived_at IS NOT NULL, team_id
  INTO v_moderator, v_over, v_team_id
  FROM public.retros
  WHERE id = p_retro_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  -- Whoever left the team keeps their name on the retro, but not the role.
  IF v_moderator IS DISTINCT FROM auth.uid()
     OR NOT (public.hold_my_membership(v_team_id) OR public.still_takes_part(p_retro_id, auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF v_over THEN
    RAISE EXCEPTION 'This retro is finished or archived';
  END IF;

  IF NOT public.still_takes_part(p_retro_id, p_new_user_id) THEN
    RAISE EXCEPTION 'User is not a retro participant';
  END IF;

  UPDATE public.retros SET moderator_id = p_new_user_id WHERE id = p_retro_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.dissolve_group_if_empty(p_group_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_retro_id uuid;
BEGIN
  SELECT retro_id INTO v_retro_id FROM public.retro_groups WHERE id = p_group_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Not a participant of this retro';
  END IF;

  -- Atomic: check count and delete in one transaction
  IF (SELECT COUNT(*) FROM public.retro_cards WHERE group_id = p_group_id) <= 1 THEN
    UPDATE public.retro_cards SET group_id = NULL WHERE group_id = p_group_id;
    DELETE FROM public.retro_groups WHERE id = p_group_id;
  END IF;
END;
$$;

-- One's own cards: only while one takes part. The authorship alone stays forever.
ALTER POLICY "Authors can delete own cards" ON public.retro_cards
  USING (author_id = auth.uid() AND retro_id IN (SELECT public.my_retro_ids()));
ALTER POLICY "Author can reveal card" ON public.retro_cards
  USING (author_id = auth.uid() AND retro_id IN (SELECT public.my_retro_ids()));

-- ---------------------------------------------------------------------------
-- Becoming a member
-- ---------------------------------------------------------------------------

-- Whether the address of a retro may add this person to its team.
CREATE OR REPLACE FUNCTION public.retro_link_admits(p_retro_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.retros r
    WHERE r.id = p_retro_id AND r.team_id IS NOT NULL AND r.archived_at IS NULL AND r.phase IS DISTINCT FROM 'summary'
      AND COALESCE(
        -- Left by themselves: yes. Removed: no.
        (SELECT d.removed_at IS DISTINCT FROM d.left_at FROM public.team_departures d
         WHERE d.team_id = r.team_id AND d.user_id = p_user_id),
        -- No departure on record. Somebody who has been active in this team was a
        -- member before departures were recorded, and nothing tells whether they
        -- left or were removed: they need an invitation, like people who were removed.
        NOT (
          EXISTS (SELECT 1 FROM public.retros t WHERE t.team_id = r.team_id AND p_user_id IN (t.created_by, t.moderator_id))
          OR EXISTS (SELECT 1 FROM public.retro_participants x JOIN public.retros t ON t.id = x.retro_id
                     WHERE t.team_id = r.team_id AND x.user_id = p_user_id)
          OR EXISTS (SELECT 1 FROM public.retro_cards x JOIN public.retros t ON t.id = x.retro_id
                     WHERE t.team_id = r.team_id AND x.author_id = p_user_id)
          OR EXISTS (SELECT 1 FROM public.action_items x JOIN public.retros t ON t.id = x.retro_id
                     WHERE t.team_id = r.team_id AND p_user_id IN (x.created_by, x.assigned_to_user_id))
          OR EXISTS (SELECT 1 FROM public.invite_links x WHERE x.team_id = r.team_id AND x.created_by = p_user_id)
          OR EXISTS (SELECT 1 FROM public.retro_templates x WHERE x.team_id = r.team_id AND x.created_by = p_user_id))))
$$;

-- The team an invitation adds this person to, if it does. Invitations last a day;
-- one that claims to last longer was not made by the application. clock_timestamp(),
-- like the time of a removal: now() stands still while a request waits for a lock.
CREATE OR REPLACE FUNCTION public.invite_admits(p_token text, p_user_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT i.team_id
  FROM public.invite_links i
  WHERE i.token = p_token
    AND i.expires_at > clock_timestamp() AND i.created_at <= clock_timestamp() AND i.expires_at <= i.created_at + interval '25 hours'
    AND NOT EXISTS (SELECT 1 FROM public.team_departures d
                    WHERE d.team_id = i.team_id AND d.user_id = p_user_id AND d.removed_at >= i.created_at)
$$;

CREATE OR REPLACE FUNCTION public.join_team_via_retro(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id uuid;
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT team_id INTO v_team_id FROM public.retros WHERE id = p_retro_id;
  IF v_team_id IS NULL THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  INSERT INTO public.team_members (team_id, user_id, role)
  VALUES (v_team_id, v_user_id, 'member')
  ON CONFLICT (team_id, user_id) DO NOTHING;

  -- Asked afterwards: the line above waits for a removal that is being saved, and
  -- only then is it on record. An exception takes the membership back.
  IF FOUND AND NOT public.retro_link_admits(p_retro_id, v_user_id) THEN
    RAISE EXCEPTION 'This link does not add you to the team. Ask a member of the team for an invite link.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.retro_participants (retro_id, user_id, online)
  VALUES (p_retro_id, v_user_id, true)
  ON CONFLICT (retro_id, user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_team_via_invite(p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id uuid;
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_team_id := public.invite_admits(p_token, v_user_id);
  IF v_team_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired invite token';
  END IF;

  INSERT INTO public.team_members (team_id, user_id, role)
  VALUES (v_team_id, v_user_id, 'member')
  ON CONFLICT (team_id, user_id) DO NOTHING;

  -- Again, for the same reason as in join_team_via_retro.
  IF FOUND AND public.invite_admits(p_token, v_user_id) IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired invite token';
  END IF;
END;
$$;

-- What the invitation page shows. To somebody it does not admit it looks expired.
CREATE OR REPLACE FUNCTION public.invite_team_name(p_token text)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.name::text FROM public.teams t WHERE t.id = public.invite_admits(p_token, auth.uid())
$$;

-- What the retro page asks first. To somebody who is not in the team and cannot
-- join through this link, the retro does not exist. Not for visitors: they learned
-- the names of retros and teams from it.
CREATE OR REPLACE FUNCTION public.check_retro_access(p_retro_id uuid)
RETURNS TABLE (team_id uuid, team_name text, retro_name text, is_team_member boolean)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT x.team_id, x.team_name, x.retro_name, x.is_member
  FROM (
    SELECT r.team_id, t.name::text AS team_name, r.name::text AS retro_name,
      EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = auth.uid()) AS is_member
    FROM public.retros r JOIN public.teams t ON t.id = r.team_id
    WHERE r.id = p_retro_id AND auth.uid() IS NOT NULL
  ) x
  WHERE x.is_member OR public.retro_link_admits(p_retro_id, auth.uid())
$$;

-- An owner adds nobody but themselves, when the team is created; everybody else
-- joins by accepting. The owner stays: a team without its owner cannot be managed.
ALTER POLICY "Owners can add members" ON public.team_members
  WITH CHECK (user_id = auth.uid() AND public.is_team_owner(team_id));
ALTER POLICY "Owners can remove members" ON public.team_members
  USING (public.is_team_owner(team_id) AND user_id <> auth.uid());

-- One takes part oneself. Entries of guests, which have no user, stay as they were.
ALTER POLICY "Users can insert participants" ON public.retro_participants
  WITH CHECK (
    (user_id = auth.uid() OR user_id IS NULL)
    AND EXISTS (SELECT 1 FROM public.retros r JOIN public.team_members tm ON tm.team_id = r.team_id
                WHERE r.id = retro_participants.retro_id AND tm.user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- In one's own name
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_new_retro()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF (NEW.created_by = auth.uid()) IS NOT TRUE
       OR COALESCE(NEW.moderator_id, NEW.created_by) IS DISTINCT FROM NEW.created_by
       OR NEW.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'A retro can only be created in your own name' USING ERRCODE = '42501';
    END IF;
    -- It decides which retro is the previous one.
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_new_retro ON public.retros;
CREATE TRIGGER guard_new_retro BEFORE INSERT ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.guard_new_retro();

CREATE OR REPLACE FUNCTION public.guard_new_invite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF (NEW.created_by = auth.uid()) IS NOT TRUE THEN
      RAISE EXCEPTION 'An invitation can only be created in your own name' USING ERRCODE = '42501';
    END IF;
    -- Somebody who is being removed waits here and is refused. The other way round
    -- the removal waits, and is therefore later than the invitation.
    IF NOT public.hold_my_membership(NEW.team_id) THEN
      RAISE EXCEPTION 'Only a member of the team can invite' USING ERRCODE = '42501';
    END IF;
    v_now := clock_timestamp();
    -- As src/app/actions/team.ts makes them: 32 random bytes, for one day.
    IF (NEW.token ~ '^[0-9a-f]{64}$' AND NEW.expires_at > v_now AND NEW.expires_at <= v_now + interval '25 hours') IS NOT TRUE THEN
      RAISE EXCEPTION 'This is not a valid invitation' USING ERRCODE = '42501';
    END IF;
    -- Compared with the time of a removal, which is taken the same way.
    NEW.created_at := v_now;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_new_invite ON public.invite_links;
CREATE TRIGGER guard_new_invite BEFORE INSERT ON public.invite_links
  FOR EACH ROW EXECUTE FUNCTION public.guard_new_invite();

-- In a profile only name and picture: teammates take the e-mail address for a real one.
REVOKE UPDATE ON public.users FROM anon, authenticated;
GRANT UPDATE (full_name, avatar_url) ON public.users TO authenticated;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

-- For the other functions only: they answer about anybody.
REVOKE ALL ON FUNCTION public.takes_part_in_retro(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.still_takes_part(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retro_link_admits(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invite_admits(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_retro_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_retro_access(uuid) TO authenticated;
-- Answers only about the caller; the guard of invitations runs with their rights.
REVOKE ALL ON FUNCTION public.hold_my_membership(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hold_my_membership(uuid) TO authenticated;

-- These run with the rights of their owner and did not say where they look names up.
ALTER FUNCTION public.is_team_member(uuid) SET search_path = public;
ALTER FUNCTION public.can_create_retro(uuid) SET search_path = public;
ALTER FUNCTION public.check_vote_limit() SET search_path = public;
ALTER FUNCTION public.handle_new_user() SET search_path = public;
ALTER FUNCTION public.handle_group_dissolution() SET search_path = public;

NOTIFY pgrst, 'reload schema';
COMMIT;
