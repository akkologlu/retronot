-- Undoes 067: the rule of 005, word for word. It makes every invite code of
-- every team readable for anybody, so use it only if the application has to go
-- back to a version from before 066, and only for as long as that version runs.
DROP POLICY IF EXISTS "Anyone can view invite by token" ON public.invite_links;
CREATE POLICY "Anyone can view invite by token" ON public.invite_links
  FOR SELECT USING (true);
