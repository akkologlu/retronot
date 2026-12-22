-- Undoes 064: the rules as they were after 063. Changes no data.
BEGIN;
ALTER POLICY "Participants can view groups" ON public.retro_groups USING (
  EXISTS (SELECT 1 FROM public.retro_participants rp WHERE rp.retro_id = retro_groups.retro_id AND rp.user_id = auth.uid()));
ALTER POLICY "Participants can view votes" ON public.retro_votes USING (
  EXISTS (SELECT 1 FROM public.retro_participants rp WHERE rp.retro_id = retro_votes.retro_id AND rp.user_id = auth.uid()));
ALTER POLICY "Participants can view cards" ON public.retro_cards USING (
  EXISTS (SELECT 1 FROM public.retro_participants rp WHERE rp.retro_id = retro_cards.retro_id AND rp.user_id = auth.uid()));
ALTER POLICY "Team members can view cards" ON public.retro_cards USING (
  EXISTS (SELECT 1 FROM public.retros r JOIN public.team_members tm ON tm.team_id = r.team_id
          WHERE r.id = retro_cards.retro_id AND tm.user_id = auth.uid()));
ALTER POLICY "Participants can view action items" ON public.action_items USING (
  EXISTS (SELECT 1 FROM public.retro_participants rp WHERE rp.retro_id = action_items.retro_id AND rp.user_id = auth.uid()));
ALTER POLICY "Team members can view action items" ON public.action_items USING (
  EXISTS (SELECT 1 FROM public.retros r JOIN public.team_members tm ON tm.team_id = r.team_id
          WHERE r.id = action_items.retro_id AND tm.user_id = auth.uid()));
ALTER POLICY "Participants can vote" ON public.retro_votes WITH CHECK (
  participant_id IN (SELECT id FROM public.retro_participants WHERE user_id = auth.uid())
  AND EXISTS (SELECT 1 FROM public.retro_participants rp WHERE rp.id = retro_votes.participant_id AND rp.retro_id = rp.retro_id));
ALTER POLICY "Participants can retract votes" ON public.retro_votes USING (
  participant_id IN (SELECT id FROM public.retro_participants WHERE user_id = auth.uid()));
DROP FUNCTION public.my_retro_ids();
DROP FUNCTION public.my_participant_ids();
DROP FUNCTION public.my_team_retro_ids();
COMMIT;
