-- Notifications when a team starts a new retrospective (Web Push).
--
-- 1. push_subscriptions: one row for each browser that wants notifications. It
--    belongs to the account and the login it was saved from. Nobody can read it
--    through the API, not even its owner: whoever knows its values can send to it.
-- 2. notification_settings, team_notification_mutes: what a person chose. No row
--    means notifications are on, so existing accounts and teams need no data.
-- 3. retro_notifications: which retros were announced, so that each one is
--    announced once.
-- 4. push_sender: the hash of a secret that only the server of the application
--    knows. Without a row here nothing is ever sent, which is also the way to
--    switch notifications off: DELETE FROM public.push_sender;
-- 5. A daily job (pg_cron, an extension that comes with Supabase) deletes browsers in which
--    nobody has opened the application for 90 days.
--
-- Only adds: no existing table, function or rule changes, and no data either.
-- Works with the application before and after it. Safe to repeat.
-- Before: supabase/checks/989_notifications_preflight.sql
-- Undo:   supabase/operations/rollback_072_retro_notifications.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.team_members') IS NULL
     OR to_regclass('public.retros') IS NULL
     OR to_regclass('auth.sessions') IS NULL
     OR to_regprocedure('auth.jwt()') IS NULL
     OR to_regprocedure('public.is_team_member(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute
                    WHERE attrelid = to_regclass('public.retros') AND attname = 'archived_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Nothing was changed: the schema this migration builds on is not complete';
  END IF;
END $$;

-- Tables --------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- auth.sessions.id. No foreign key: signing out must never depend on this table.
  session_id uuid NOT NULL,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  -- The last visit: the application saves the subscription again on every page load.
  saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_id_idx ON public.push_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS public.notification_settings (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  -- Set once the person has said "Maybe later": they are not asked again.
  prompt_dismissed_at timestamptz,
  -- The last test notification. Not in the subscription: that can be removed and saved again.
  tested_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.team_notification_mutes (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, team_id)
);
CREATE INDEX IF NOT EXISTS team_notification_mutes_team_id_idx ON public.team_notification_mutes (team_id);

CREATE TABLE IF NOT EXISTS public.retro_notifications (
  retro_id uuid PRIMARY KEY REFERENCES public.retros(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS retro_notifications_recent_idx ON public.retro_notifications (created_by, created_at);

CREATE TABLE IF NOT EXISTS public.push_sender (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  secret_sha256 text NOT NULL CHECK (secret_sha256 ~ '^[0-9a-f]{64}$')
);

ALTER TABLE public.push_subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_settings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_notification_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retro_notifications     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_sender             ENABLE ROW LEVEL SECURITY;

-- Supabase grants everything on new tables to the API roles.
REVOKE ALL ON public.push_subscriptions, public.notification_settings, public.team_notification_mutes,
              public.retro_notifications, public.push_sender FROM PUBLIC, anon, authenticated;
-- Everything but tested_at, which limits the test notifications.
GRANT SELECT, INSERT (user_id, enabled, prompt_dismissed_at), UPDATE (user_id, enabled, prompt_dismissed_at)
  ON public.notification_settings TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.team_notification_mutes TO authenticated;

DROP POLICY IF EXISTS "Own notification settings" ON public.notification_settings;
CREATE POLICY "Own notification settings" ON public.notification_settings
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Own team mutes" ON public.team_notification_mutes;
CREATE POLICY "Own team mutes" ON public.team_notification_mutes
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "Mute own teams" ON public.team_notification_mutes;
CREATE POLICY "Mute own teams" ON public.team_notification_mutes
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()) AND public.is_team_member(team_id));
DROP POLICY IF EXISTS "Unmute teams" ON public.team_notification_mutes;
CREATE POLICY "Unmute teams" ON public.team_notification_mutes
  FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));

-- For the browser: only about the caller ------------------------------------

-- Only the push services of the browsers. The server sends requests to these
-- addresses, so anything else could point it at another machine. The server
-- checks again before it sends: src/lib/push/endpoint.ts has the same list.
CREATE OR REPLACE FUNCTION public.is_push_endpoint(p_endpoint text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(length(p_endpoint) <= 1024 AND p_endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[!-~]+$', false);
$$;

-- Messages never contain the values: they end up in logs.
CREATE OR REPLACE FUNCTION public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_session uuid := (auth.jwt() ->> 'session_id')::uuid;
BEGIN
  IF v_user IS NULL OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_session AND user_id = v_user) THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  -- 65 bytes and 16 bytes, base64url.
  IF NOT public.is_push_endpoint(p_endpoint)
     OR (p_p256dh ~ '^[A-Za-z0-9_-]{87}$') IS NOT TRUE OR (p_auth ~ '^[A-Za-z0-9_-]{22}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Not a push subscription' USING ERRCODE = '22023';
  END IF;

  -- One browser has one subscription. When another account signs in there, it goes
  -- over to that account. The keys prove that the caller is this browser.
  INSERT INTO public.push_subscriptions AS s (user_id, session_id, endpoint, p256dh, auth)
  VALUES (v_user, v_session, p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id, saved_at = now()
    WHERE s.p256dh = EXCLUDED.p256dh AND s.auth = EXCLUDED.auth;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not a push subscription' USING ERRCODE = '22023';
  END IF;

  -- Browsers that are signed out, and all but the ten used last.
  DELETE FROM public.push_subscriptions s
  WHERE s.user_id = v_user AND s.endpoint <> p_endpoint
    AND (NOT EXISTS (SELECT 1 FROM auth.sessions a WHERE a.id = s.session_id AND a.user_id = s.user_id)
         OR s.id IN (SELECT o.id FROM public.push_subscriptions o
                     WHERE o.user_id = v_user AND o.endpoint <> p_endpoint
                     ORDER BY o.saved_at DESC, o.id OFFSET 9));
END;
$$;

-- The own browsers, and the browser the caller is using: it may still belong to the
-- account that was signed in there before. The keys prove that, as in the function above;
-- the address alone does not. Waiting for the push service to report a browser is not
-- enough; not every one does. The answer is the same whether something was deleted or not.
CREATE OR REPLACE FUNCTION public.remove_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.push_subscriptions
  WHERE endpoint = p_endpoint AND auth.uid() IS NOT NULL
    AND (user_id = auth.uid() OR (p256dh = p_p256dh AND auth = p_auth));
$$;

-- For the server of the application -----------------------------------------
-- It calls these as the person who is signed in, and adds its secret. So neither
-- a person without the server nor the secret without a login gets anywhere.

CREATE OR REPLACE FUNCTION public.assert_push_sender(p_secret text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.push_sender
    WHERE secret_sha256 = encode(sha256(convert_to(p_secret, 'UTF8')), 'hex')
  ) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- Everything the announcement of a retro needs, once: NULL when it was announced
-- before, is not new, is not the caller's, or the caller announced ten retros in
-- the last hour. The names and the recipients come from here, not from the caller.
CREATE OR REPLACE FUNCTION public.claim_retro_notification(p_secret text, p_retro_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_retro record;
BEGIN
  PERFORM public.assert_push_sender(p_secret);

  SELECT r.id, r.name, r.team_id, t.name AS team_name, u.full_name AS creator_name
  INTO v_retro
  FROM public.retros r
  JOIN public.teams t ON t.id = r.team_id
  JOIN public.users u ON u.id = r.created_by
  WHERE r.id = p_retro_id AND r.created_by = v_user AND r.phase = 'lobby' AND r.archived_at IS NULL
    AND r.created_at > now() - interval '5 minutes'
    AND EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = r.team_id AND m.user_id = v_user);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- One after the other for the same person, or the count below misses some.
  PERFORM pg_advisory_xact_lock(hashtextextended('retro_notifications:' || v_user, 0));
  IF (SELECT count(*) FROM public.retro_notifications
      WHERE created_by = v_user AND created_at > now() - interval '1 hour') >= 10 THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.retro_notifications (retro_id, team_id, created_by)
  VALUES (v_retro.id, v_retro.team_id, v_user)
  ON CONFLICT (retro_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'retro', v_retro.name,
    'team', v_retro.team_name,
    'creator', v_retro.creator_name,
    'devices', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
      FROM public.team_members m
      JOIN public.push_subscriptions s ON s.user_id = m.user_id
      -- A browser that is signed out gets nothing, wherever it was signed out from.
      JOIN auth.sessions a ON a.id = s.session_id AND a.user_id = s.user_id AND (a.not_after IS NULL OR a.not_after > now())
      WHERE m.team_id = v_retro.team_id AND m.user_id <> v_user
        -- Those the daily job is about to delete.
        AND s.saved_at > now() - interval '90 days'
        AND NOT EXISTS (SELECT 1 FROM public.notification_settings n WHERE n.user_id = m.user_id AND NOT n.enabled)
        AND NOT EXISTS (SELECT 1 FROM public.team_notification_mutes x WHERE x.user_id = m.user_id AND x.team_id = m.team_id)
    ), '[]'::jsonb));
END;
$$;

-- The caller's own browser, for a test notification; at most one per person in ten seconds.
CREATE OR REPLACE FUNCTION public.claim_test_notification(p_secret text, p_endpoint text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_device record;
BEGIN
  PERFORM public.assert_push_sender(p_secret);

  SELECT id, endpoint, p256dh, auth INTO v_device
  FROM public.push_subscriptions WHERE endpoint = p_endpoint AND user_id = auth.uid();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'missing');
  END IF;
  INSERT INTO public.notification_settings AS n (user_id, tested_at) VALUES (auth.uid(), now())
  ON CONFLICT (user_id) DO UPDATE SET tested_at = now()
    WHERE n.tested_at IS NULL OR n.tested_at < now() - interval '10 seconds';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'wait');
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'device', to_jsonb(v_device));
END;
$$;

-- Browsers whose push service answered that they are gone.
CREATE OR REPLACE FUNCTION public.drop_push_subscriptions(p_secret text, p_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_push_sender(p_secret);
  DELETE FROM public.push_subscriptions WHERE id = ANY (p_ids);
END;
$$;

-- For the daily job -----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.delete_inactive_push_subscriptions()
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  DELETE FROM public.push_subscriptions WHERE saved_at <= now() - interval '90 days';
$$;

REVOKE ALL ON FUNCTION
  public.is_push_endpoint(text), public.assert_push_sender(text),
  public.save_push_subscription(text, text, text), public.remove_push_subscription(text, text, text),
  public.claim_retro_notification(text, uuid), public.claim_test_notification(text, text),
  public.drop_push_subscriptions(text, uuid[]), public.delete_inactive_push_subscriptions()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.save_push_subscription(text, text, text), public.remove_push_subscription(text, text, text),
  public.claim_retro_notification(text, uuid), public.claim_test_notification(text, text),
  public.drop_push_subscriptions(text, uuid[])
TO authenticated;

-- Scheduling a name again replaces its job. The time is UTC.
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NULL THEN
    CREATE EXTENSION pg_cron;
  END IF;
  PERFORM cron.schedule('delete-inactive-push-subscriptions', '17 3 * * *',
                        'SELECT public.delete_inactive_push_subscriptions()');
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
