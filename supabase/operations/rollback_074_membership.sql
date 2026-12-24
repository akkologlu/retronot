-- Undoes 074 as far as that is safe. Changes no data. Safe to repeat.
--
-- Use it only if 074 refuses something the application has to do. It works with
-- the application from before 074 and with the one after it.
--
-- Back to how it was before 074:
--   * the address of any retro adds people to the team, also those who were removed
--   * an owner can add anybody to the team, a member can enter anybody in a retro
--   * retros and invitations can be created in another name, profiles can show any
--     e-mail address, and visitors learn the names of retros and teams
--   * people who take part in a retro without being in its team have access again
--
-- Stays, on purpose:
--   * leaving a team deletes nothing: the old rule destroyed finished retros
--   * so entries of people who left are still there. The old rules would let them
--     in through those entries, so they stay shut out: team_departures knows them
--   * team_departures itself, which goes on recording, for when 074 is applied again
--   * requests that are running while somebody is removed: they still wait for it
--   * the fixed search_path of the functions
--
-- Undo 074 before any earlier migration: the files that undo 064, 068, 069, 070 and
-- 073 know nothing of kept entries. Running one of those afterwards is described in
-- docs/database-readiness.md, section 16.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.team_departures') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: 074 is not in place';
  END IF;
END $$;

-- An entry is enough again, unless the person is known to have left the team.
CREATE OR REPLACE FUNCTION public.takes_part_in_retro(p_retro_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
    WHERE rp.retro_id = p_retro_id AND rp.user_id = p_user_id
      AND (EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id)
        OR NOT EXISTS (SELECT 1 FROM public.team_departures d WHERE d.team_id = r.team_id AND d.user_id = rp.user_id)))
$$;

-- The same for requests that change something; they still wait for a removal.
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
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.team_members m WHERE m.team_id = v_team_id AND m.user_id = p_user_id FOR KEY SHARE;
  RETURN FOUND OR NOT EXISTS (SELECT 1 FROM public.team_departures d WHERE d.team_id = v_team_id AND d.user_id = p_user_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.my_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rp.retro_id FROM public.retro_participants rp JOIN public.retros r ON r.id = rp.retro_id
  WHERE rp.user_id = (SELECT auth.uid())
    AND (EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = rp.user_id)
      OR NOT EXISTS (SELECT 1 FROM public.team_departures d WHERE d.team_id = r.team_id AND d.user_id = rp.user_id))
$$;

CREATE OR REPLACE FUNCTION public.my_participant_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rp.id FROM public.retro_participants rp
  WHERE rp.user_id = (SELECT auth.uid()) AND rp.retro_id IN (SELECT public.my_retro_ids())
$$;

CREATE OR REPLACE FUNCTION public.my_open_retro_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT r.id FROM public.my_retro_ids() AS mine (id) JOIN public.retros r ON r.id = mine.id
  WHERE r.phase IN ('group', 'vote', 'discuss', 'summary')
  UNION ALL
  SELECT r.id FROM public.team_members tm JOIN public.retros r ON r.team_id = tm.team_id
  WHERE tm.user_id = (SELECT auth.uid()) AND r.phase IN ('group', 'vote', 'discuss', 'summary')
$$;

-- Joining, word for word as in 055 and 066.
CREATE OR REPLACE FUNCTION public.join_team_via_invite(p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id UUID;
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT team_id INTO v_team_id
  FROM public.invite_links
  WHERE token = p_token
    AND (expires_at IS NULL OR expires_at > now());

  IF v_team_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired invite token';
  END IF;

  INSERT INTO public.team_members (team_id, user_id, role)
  VALUES (v_team_id, v_user_id, 'member')
  ON CONFLICT (team_id, user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_team_via_retro(p_retro_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id UUID;
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT team_id INTO v_team_id
  FROM public.retros
  WHERE id = p_retro_id;

  IF v_team_id IS NULL THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  INSERT INTO public.team_members (team_id, user_id, role)
  VALUES (v_team_id, v_user_id, 'member')
  ON CONFLICT (team_id, user_id) DO NOTHING;

  INSERT INTO public.retro_participants (retro_id, user_id, online)
  VALUES (p_retro_id, v_user_id, true)
  ON CONFLICT (retro_id, user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.invite_team_name(p_token text)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.name::text
  FROM public.invite_links i
  JOIN public.teams t ON t.id = i.team_id
  WHERE i.token = p_token
    AND (i.expires_at IS NULL OR i.expires_at > now())
$$;

CREATE OR REPLACE FUNCTION public.check_retro_access(p_retro_id uuid)
RETURNS TABLE (team_id uuid, team_name text, retro_name text, is_team_member boolean)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    r.team_id,
    t.name::TEXT AS team_name,
    r.name::TEXT AS retro_name,
    EXISTS(
      SELECT 1 FROM public.team_members tm
      WHERE tm.team_id = r.team_id AND tm.user_id = auth.uid()
    ) AS is_team_member
  FROM public.retros r
  JOIN public.teams t ON t.id = r.team_id
  WHERE r.id = p_retro_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.check_retro_access(uuid) TO PUBLIC, anon;
DROP FUNCTION IF EXISTS public.retro_link_admits(uuid, uuid);
DROP FUNCTION IF EXISTS public.invite_admits(text, uuid);

ALTER POLICY "Owners can add members" ON public.team_members WITH CHECK (public.is_team_owner(team_id));
ALTER POLICY "Owners can remove members" ON public.team_members USING (public.is_team_owner(team_id));
ALTER POLICY "Users can insert participants" ON public.retro_participants
  WITH CHECK (EXISTS (SELECT 1 FROM public.retros r JOIN public.team_members tm ON r.team_id = tm.team_id
                      WHERE r.id = retro_participants.retro_id AND tm.user_id = auth.uid()));

DROP TRIGGER IF EXISTS guard_new_retro ON public.retros;
DROP FUNCTION IF EXISTS public.guard_new_retro();
DROP TRIGGER IF EXISTS guard_new_invite ON public.invite_links;
DROP FUNCTION IF EXISTS public.guard_new_invite();

GRANT UPDATE ON public.users TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
