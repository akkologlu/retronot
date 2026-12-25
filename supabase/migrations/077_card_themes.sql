-- A card can have a design ("mood"). Who may see and change it follows the text.
--
-- 1. retro_cards.theme, 'classic' for every card there is and for every new one that
--    does not say otherwise.
-- 2. Like the text (070) it cannot be read from the table, and the change feed leaves
--    it out. board_cards_themed() gives what board_cards() gives, and the design of
--    every card whose text it gives: one's own at any time, that of others once the
--    texts are open. Before that it is NULL for every card of somebody else, also for
--    those without a design, so that nothing tells them apart.
-- 3. set_card_theme() changes it: for the author, until voting starts, as the text
--    (075). There is no right to change the column directly: protect_card_owner() (069)
--    refuses a different value and accepts the same one, so with eight designs anybody
--    could find out by trying.
--
-- Changes no existing card, rule, trigger or function. board_cards() stays as 074 made
-- it and decides alone who gets which card and text; a later change of it holds here
-- too. So 074 and 075 can be applied again before or after this. Needs 070, 074 and
-- 075. Safe to repeat.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/985_engagement_preflight.sql
-- Undo:   supabase/operations/rollback_077_card_themes.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL
     OR to_regprocedure('public.board_cards(uuid)') IS NULL
     OR to_regprocedure('public.protect_cards_by_phase()') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 070, 074 and 075 have to be in place first';
  END IF;
  -- With a right to the whole table a new column would be open to everybody.
  IF has_table_privilege('authenticated', 'public.retro_cards', 'SELECT') OR has_table_privilege('anon', 'public.retro_cards', 'SELECT')
     OR has_table_privilege('authenticated', 'public.retro_cards', 'UPDATE') OR has_table_privilege('anon', 'public.retro_cards', 'UPDATE') THEN
    RAISE EXCEPTION 'Nothing was changed: the cards can be read from the table; migration 070 has to be in place first';
  END IF;
END $$;

ALTER TABLE public.retro_cards ADD COLUMN IF NOT EXISTS theme text NOT NULL DEFAULT 'classic'
  CONSTRAINT retro_cards_theme_known
  CHECK (theme IN ('classic', 'on_fire', 'heartbroken', 'celebration', 'finally', 'frustrated', 'im_dead', 'love_it'));

-- A hidden text is empty (070): then the design is hidden as well.
CREATE OR REPLACE FUNCTION public.board_cards_themed(p_retro_id uuid)
RETURNS TABLE (id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid,
               author_id uuid, author_revealed boolean, created_at timestamptz, theme text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT b.id, b.retro_id, b.content, b.column_name, b.group_id, b.participant_id,
    b.author_id, b.author_revealed, b.created_at,
    CASE WHEN b.content <> '' THEN c.theme END
  FROM public.board_cards(p_retro_id) b
  JOIN public.retro_cards c ON c.id = b.id
$$;
REVOKE ALL ON FUNCTION public.board_cards_themed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.board_cards_themed(uuid) TO authenticated;

-- Runs with the rights of its owner, so the guards of the table let it pass: what they
-- ask of a change of the text is asked here. A card of somebody else and one that does
-- not exist get the same answer.
CREATE OR REPLACE FUNCTION public.set_card_theme(p_card_id uuid, p_theme text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
BEGIN
  SELECT c.retro_id INTO v_retro_id FROM public.retro_cards c
  WHERE c.id = p_card_id AND c.author_id = auth.uid();
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  -- People vote for the card they see: the phase holds until this is saved.
  PERFORM 1 FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase IN ('review', 'write', 'group') AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This card can no longer be changed: the retro has moved on' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;

  UPDATE public.retro_cards c SET theme = p_theme
  WHERE c.id = p_card_id AND c.author_id = auth.uid() AND c.theme IS DISTINCT FROM p_theme;
  RETURN p_theme;
END;
$$;
REVOKE ALL ON FUNCTION public.set_card_theme(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_card_theme(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
