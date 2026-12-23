-- The rules the application has for retros and votes now hold in the database.
--
-- Until now only the application knew them. Through the API, any member of the
-- team could change the timer, the vote limit and the card under discussion,
-- the moderator could skip phases or reopen a finished retro, and votes were
-- accepted in every phase, also when a click arrived after voting had ended.
-- Votes sent at the same moment could also pass the limit together.
--
-- 1. A retro is changed by its moderator, one phase at a time. Its creator
--    archives it and brings it back; in between nobody changes it.
-- 2. Votes are cast and taken back while the retro is voting, on its own cards.
--    The votes of one participant are counted one after the other.
-- 3. The moderator of a finished or archived retro does not change.
--
-- Changes no data. Works with the application before and after it. Needs 034, 058
-- and 062, whose triggers stay as they are. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
-- Before: supabase/checks/993_phase_rules_preflight.sql
-- Undo:   supabase/operations/rollback_068_phase_rules.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.retro_presence') IS NULL
     OR to_regprocedure('public.claim_moderator(uuid)') IS NULL
     OR to_regprocedure('public.transfer_moderator(uuid, uuid)') IS NULL
     OR (SELECT count(*) FROM pg_trigger t
         JOIN (VALUES ('public.retros', 'guard_moderator_id', 'public.guard_moderator_id()'),
                      ('public.retros', 'guard_action_review', 'public.guard_action_review()'),
                      ('public.retro_votes', 'enforce_vote_limit', 'public.check_vote_limit()')) AS n(tbl, trg, fn)
           ON t.tgrelid = to_regclass(n.tbl) AND t.tgname = n.trg AND t.tgfoid = to_regprocedure(n.fn)
         WHERE t.tgenabled IN ('O', 'A')) <> 3 THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 034, 058 and 062 have to be in place first';
  END IF;
END $$;

-- 1. Like the guards of 058 and 062 this must stay SECURITY INVOKER:
--    current_user is a client role only for a change that comes straight from
--    the API, not for claim_moderator, a review decision or a foreign key.
--    It compares the whole row, so a new column is protected without a change here.
--    The name puts it after those guards: their messages stay as they are.
CREATE OR REPLACE FUNCTION public.guard_retro_changes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_unarchived public.retros;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at
     AND (OLD.created_by = auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Only the creator can archive a retro' USING ERRCODE = '42501';
  END IF;

  v_unarchived := NEW;
  v_unarchived.archived_at := OLD.archived_at;
  IF v_unarchived IS DISTINCT FROM OLD AND OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This retro is archived' USING ERRCODE = '42501';
  END IF;
  IF v_unarchived IS DISTINCT FROM OLD
     AND (COALESCE(OLD.moderator_id, OLD.created_by) = auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Only the moderator can change a retro' USING ERRCODE = '42501';
  END IF;

  -- The same steps as src/lib/phases.ts. Whether a retro has a review to start,
  -- to finish or to go back to is decided by guard_action_review (062).
  IF NEW.phase IS DISTINCT FROM OLD.phase
     AND ((OLD.phase, NEW.phase) IN (
       ('lobby', 'review'), ('lobby', 'write'), ('review', 'write'), ('write', 'group'),
       ('group', 'vote'), ('vote', 'discuss'), ('discuss', 'summary'),
       ('write', 'review'), ('group', 'write'), ('vote', 'group'), ('discuss', 'vote')
     )) IS NOT TRUE THEN
    RAISE EXCEPTION 'A retro cannot go from this phase to that one' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER guard_retro_changes
  BEFORE UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.guard_retro_changes();

-- 2. Whether the caller can vote on this card now, with this participant entry.
--    SECURITY DEFINER, because the locks need more rights than a participant
--    has. It only answers about the caller, and only locks for them.
CREATE OR REPLACE FUNCTION public.voting_is_open(p_retro_id uuid, p_participant_id uuid, p_card_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- FOR SHARE: waits for a phase change that is being saved, and that change
  -- waits for this vote, so no vote is saved after voting has ended.
  PERFORM 1 FROM public.retros r
  WHERE r.id = p_retro_id AND r.phase = 'vote' AND r.archived_at IS NULL
    AND EXISTS (SELECT 1 FROM public.retro_participants p
                WHERE p.id = p_participant_id AND p.retro_id = p_retro_id AND p.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM public.retro_cards c WHERE c.id = p_card_id AND c.retro_id = p_retro_id)
  FOR SHARE OF r;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- The votes of one participant wait for each other here, those of different
  -- participants do not. After the retro, like everything that deletes one.
  PERFORM 1 FROM public.retro_participants WHERE id = p_participant_id FOR NO KEY UPDATE;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.voting_is_open(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voting_is_open(uuid, uuid, uuid) TO authenticated;

-- SECURITY INVOKER for the same reason as above: votes still disappear together
-- with their card or participant, in every phase.
CREATE OR REPLACE FUNCTION public.guard_votes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' AND NOT public.voting_is_open(NEW.retro_id, NEW.participant_id, NEW.card_id)
       OR TG_OP = 'DELETE' AND NOT public.voting_is_open(OLD.retro_id, OLD.participant_id, OLD.card_id) THEN
      RAISE EXCEPTION 'Voting is not open right now' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Triggers run in the order of their names. This one has to come before
-- enforce_vote_limit (034): that one counts the votes, and only once the lock is
-- held does it see all of them.
CREATE OR REPLACE TRIGGER a_guard_votes
  BEFORE INSERT OR DELETE ON public.retro_votes
  FOR EACH ROW EXECUTE FUNCTION public.guard_votes();

-- 3. Both as in 058, plus one check on the row that is locked anyway.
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
  IF NOT EXISTS (
    SELECT 1 FROM public.retro_participants
    WHERE retro_id = p_retro_id AND user_id = auth.uid()
  ) THEN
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

-- Whether the other person is online is not asked: a heartbeat can be late. If
-- nobody is there, any participant can take the role with claim_moderator.
CREATE OR REPLACE FUNCTION public.transfer_moderator(p_retro_id uuid, p_new_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moderator uuid;
  v_over boolean;
BEGIN
  SELECT COALESCE(moderator_id, created_by), phase = 'summary' OR archived_at IS NOT NULL
  INTO v_moderator, v_over
  FROM public.retros
  WHERE id = p_retro_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retro not found';
  END IF;

  IF v_moderator IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF v_over THEN
    RAISE EXCEPTION 'This retro is finished or archived';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.retro_participants
    WHERE retro_id = p_retro_id AND user_id = p_new_user_id
  ) THEN
    RAISE EXCEPTION 'User is not a retro participant';
  END IF;

  UPDATE public.retros SET moderator_id = p_new_user_id WHERE id = p_retro_id;
END;
$$;

COMMIT;
