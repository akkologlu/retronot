-- Undoes 065: the rule as production had it, word for word.
-- It lets anybody signed in join every team whose id they know, so use it only
-- if people can no longer create or join teams because of 065.
DROP POLICY IF EXISTS "Users can join teams" ON public.team_members;
CREATE POLICY "Users can join teams" ON public.team_members
  FOR INSERT WITH CHECK (auth.uid() = user_id);
