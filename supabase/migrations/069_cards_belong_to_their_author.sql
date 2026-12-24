-- A card belongs to the person who wrote it, also for requests sent to the API.
--
-- Everybody who takes part may move every card into a group: that is how the
-- grouping phase works, and the rule for it (023) allows changing any column.
-- Only the text was protected (051), by comparing the caller with an author that
-- could be changed first. So anybody in a retro could reveal who wrote a card,
-- make themselves its author, and then rewrite or delete it. Cards could also be
-- added in somebody else's name.
--
-- 1. A card is added in one's own name. Everybody who takes part changes its
--    group and its column. Only its author changes the text and reveals who
--    wrote it. Nothing else about a card ever changes.
-- 2. board_cards() reads the cards of a retro without the texts and authors the
--    caller must not see. Nothing uses it yet: the application changes over to it
--    before the table itself is closed for reading.
--
-- Changes no data and closes no reading. Works with the application before and
-- after it. Needs 051 and 054, whose triggers and rules stay as they are. Safe to
-- repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not
-- enough it stops, changes nothing and can be run again.
-- Before: supabase/checks/992_card_ownership_preflight.sql
-- Undo:   supabase/operations/rollback_069_card_ownership.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger t
      JOIN (VALUES ('no_content_overwrite', 'public.prevent_card_content_overwrite()'),
                   ('no_unreveal', 'public.prevent_unrevealing_card()')) AS n(trg, fn)
        ON t.tgname = n.trg AND t.tgfoid = to_regprocedure(n.fn)
      WHERE t.tgrelid = to_regclass('public.retro_cards') AND t.tgenabled IN ('O', 'A')) <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass('public.retro_cards')
                    AND polname = 'Authors can delete own cards' AND polcmd = 'd') THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 051 and 054 have to be in place first';
  END IF;
END $$;

-- 1. Like the guards of 058, 062 and 068 this must stay SECURITY INVOKER:
--    current_user is a client role only for a change that comes straight from the
--    API, not for dissolving a group or a foreign key.
--    It compares the whole row, so a new column is protected without a change here.
--    The name puts it after the triggers of 051: their messages stay as they are.
CREATE OR REPLACE FUNCTION public.protect_card_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_allowed public.retro_cards;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.author_id = auth.uid()) IS NOT TRUE
       OR NEW.participant_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.retro_participants p
         WHERE p.id = NEW.participant_id AND p.retro_id = NEW.retro_id AND p.user_id = auth.uid()) THEN
      RAISE EXCEPTION 'A card can only be added in your own name' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_allowed := OLD;
    v_allowed.group_id := NEW.group_id;
    v_allowed.column_name := NEW.column_name;
    IF OLD.author_id = auth.uid() THEN
      v_allowed.content := NEW.content;
      v_allowed.author_revealed := NEW.author_revealed;
    END IF;
    IF NEW IS DISTINCT FROM v_allowed THEN
      RAISE EXCEPTION 'This card belongs to its author' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.group_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.group_id IS DISTINCT FROM OLD.group_id)
     AND NOT EXISTS (SELECT 1 FROM public.retro_groups g WHERE g.id = NEW.group_id AND g.retro_id = NEW.retro_id) THEN
    RAISE EXCEPTION 'This group is not part of the retro' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER protect_card_owner
  BEFORE INSERT OR UPDATE ON public.retro_cards
  FOR EACH ROW EXECUTE FUNCTION public.protect_card_owner();

-- 2. SECURITY DEFINER, because it has to go on answering when the table no longer
--    does. It only answers about the caller:
--    - Until grouping starts, people who take part get every card, but the text of
--      others empty; members of the team who do not take part get nothing. That
--      includes a review one goes back to, and a phase this function does not know.
--    - From then on both read the texts.
--    - The author is given for one's own cards and for revealed ones, in every
--      phase. Moderating makes no difference.
--    Phase and cards are read in one statement, so they always fit together.
CREATE OR REPLACE FUNCTION public.board_cards(p_retro_id uuid)
RETURNS TABLE (
  id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid,
  author_id uuid, author_revealed boolean, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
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
      EXISTS (SELECT 1 FROM public.retro_participants p WHERE p.retro_id = x.id AND p.user_id = auth.uid()) AS takes_part,
      EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = x.team_id AND m.user_id = auth.uid()) AS in_team
    FROM public.retros x
    WHERE x.id = p_retro_id
  ) r
  JOIN public.retro_cards c ON c.retro_id = r.id
  WHERE r.takes_part OR (r.in_team AND r.texts_are_open)
$$;

REVOKE ALL ON FUNCTION public.board_cards(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.board_cards(uuid) TO authenticated;

COMMIT;
