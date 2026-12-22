-- The invite page asks for the team behind one invite code.
--
-- Returns the team's name for a code that exists and has not expired, otherwise
-- NULL. The page no longer reads the invite_links table for this. Visitors who
-- are not signed in may call it: they see the invitation before they log in.
--
-- Adds a function only and changes no data. Run it BEFORE the application
-- version that calls it goes live; the version before it does not use it.
CREATE OR REPLACE FUNCTION public.invite_team_name(p_token text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.name::text
  FROM public.invite_links i
  JOIN public.teams t ON t.id = i.team_id
  WHERE i.token = p_token
    AND (i.expires_at IS NULL OR i.expires_at > now())
$$;

REVOKE ALL ON FUNCTION public.invite_team_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.invite_team_name(text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
