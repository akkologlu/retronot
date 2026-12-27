-- What a card can carry besides its text: a look, "Same here" and its author for a while.
--
-- 1. Look. An author can give a card one text effect, one sticker, and mark it as an
--    unpopular opinion. Who may see and change that follows the design of 077: nobody
--    but the author while people write, not even the moderator, and everybody from
--    grouping on. None of the three can be read from the table or arrives in the change
--    feed. They are chosen while the retro writes, and at no other time.
-- 2. save_card() saves a changed text together with the look, in the one request that an
--    edit has always been. The text follows the rules it had (075): until voting starts.
-- 3. "Same here". In the discussion everybody can say once per card that they know this
--    from their own work, and take it back. Nobody sees who. The total stands on the
--    card, so it arrives with the change feed that every page has anyway. Several people
--    at once: the server of the application publishes the total once for all of them.
-- 4. An author can show their name for the length of one discussion. The name stands on
--    the card for that time and is taken off with the phase. It has nothing to do with
--    author_revealed, which is for good and is the only one that summaries and files know.
--
-- Cards that exist have no look, no signal and no name; nothing else about them changes.
-- New cards can say everything they could say before, but not a total or a name: the
-- right to add a card now names its columns. Works with the application before it.
-- Needs 074, 075, 077, 080 and 083. Safe to repeat; after running 077 or 080 again, run this again too.
-- Waits up to 5 seconds for requests that are being saved; if that is not enough it
-- stops, changes nothing and can be run again.
-- Before: supabase/checks/975_card_moments_preflight.sql
-- Undo:   supabase/operations/rollback_086_card_moments.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.takes_part_in_retro(uuid, uuid)') IS NULL
     OR to_regprocedure('public.still_takes_part(uuid, uuid)') IS NULL
     OR to_regprocedure('public.board_cards_themed(uuid)') IS NULL
     OR to_regprocedure('public.playful_offers()') IS NULL
     OR to_regprocedure('public.may_see_retro(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Nothing was changed: migrations 074, 077, 080 and 083 have to be in place first';
  END IF;
  IF has_table_privilege('authenticated', 'public.retro_cards', 'SELECT') OR has_table_privilege('anon', 'public.retro_cards', 'SELECT')
     OR has_table_privilege('authenticated', 'public.retro_cards', 'UPDATE') OR has_table_privilege('anon', 'public.retro_cards', 'UPDATE') THEN
    RAISE EXCEPTION 'Nothing was changed: the cards can be read from the table; migration 070 has to be in place first';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Columns and who may use them
-- ---------------------------------------------------------------------------

-- The names of src/lib/engagement/catalog.ts.
ALTER TABLE public.retro_cards
  ADD COLUMN IF NOT EXISTS effect text NOT NULL DEFAULT 'none'
    CONSTRAINT retro_cards_effect_known CHECK (effect IN ('none', 'pulse', 'wave', 'wobble', 'emphasis')),
  ADD COLUMN IF NOT EXISTS sticker text NOT NULL DEFAULT 'none'
    CONSTRAINT retro_cards_sticker_known CHECK (sticker IN ('none', 'flame', 'bandage', 'crown', 'rain_cloud', 'spark', 'coffee', 'melting')),
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'normal'
    CONSTRAINT retro_cards_kind_known CHECK (kind IN ('normal', 'unpopular')),
  ADD COLUMN IF NOT EXISTS same_here integer NOT NULL DEFAULT 0
    CONSTRAINT retro_cards_same_here_counts CHECK (same_here >= 0),
  -- Orders the totals: a lower number is older.
  ADD COLUMN IF NOT EXISTS same_rev bigint NOT NULL DEFAULT 0,
  -- Only while the author shows their name. Empty at any other time.
  ADD COLUMN IF NOT EXISTS shown_author uuid REFERENCES public.users(id) ON DELETE SET NULL;

GRANT SELECT (same_here, same_rev, shown_author) ON public.retro_cards TO anon, authenticated;
-- A right to the whole table would include the columns that only the functions below set.
REVOKE INSERT ON public.retro_cards FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, retro_id, content, column_name, group_id, participant_id, author_id, author_revealed, created_at, theme, effect, sticker, kind)
  ON public.retro_cards TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.retro_card_same (
  card_id uuid NOT NULL REFERENCES public.retro_cards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  retro_id uuid NOT NULL REFERENCES public.retros(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX IF NOT EXISTS retro_card_same_retro ON public.retro_card_same (retro_id, card_id);
ALTER TABLE public.retro_card_same ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retro_card_same FROM PUBLIC, anon, authenticated;

CREATE SEQUENCE IF NOT EXISTS public.retro_signals_rev;
REVOKE ALL ON SEQUENCE public.retro_signals_rev FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Reading
-- ---------------------------------------------------------------------------

-- board_cards() decides alone who gets which card and text, as for the designs (077).
-- The total is counted here, so a read is right even if nobody published it; its number
-- is the highest given so far, so that no change of before the read replaces it.
CREATE OR REPLACE FUNCTION public.board_cards_styled(p_retro_id uuid)
RETURNS TABLE (id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid,
               author_id uuid, author_revealed boolean, created_at timestamptz, theme text,
               effect text, sticker text, kind text, same_here integer, same_rev bigint, same_mine boolean, shown_author uuid)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT b.id, b.retro_id, b.content, b.column_name, b.group_id, b.participant_id,
    b.author_id, b.author_revealed, b.created_at,
    CASE WHEN b.content <> '' THEN c.theme END,
    CASE WHEN b.content <> '' THEN c.effect END,
    CASE WHEN b.content <> '' THEN c.sticker END,
    CASE WHEN b.content <> '' THEN c.kind END,
    COALESCE(s.total, 0), (SELECT v.last_value FROM public.retro_signals_rev v), COALESCE(s.mine, false), c.shown_author
  FROM public.board_cards(p_retro_id) b
  JOIN public.retro_cards c ON c.id = b.id
  LEFT JOIN (
    SELECT x.card_id, count(*)::integer AS total, bool_or(x.user_id = auth.uid()) AS mine
    FROM public.retro_card_same x WHERE x.retro_id = p_retro_id GROUP BY x.card_id
  ) s ON s.card_id = c.id
$$;
REVOKE ALL ON FUNCTION public.board_cards_styled(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.board_cards_styled(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. The text and the look
-- ---------------------------------------------------------------------------

-- What is left out (NULL) stays. Text and design: until voting starts. Effect, sticker
-- and kind: only while the retro writes. Later they stay as they are, and the answer
-- says how they are; a text that was still on its way is not lost because of them.
-- A card of somebody else and one that does not exist get the same answer.
CREATE OR REPLACE FUNCTION public.save_card(
  p_card_id uuid, p_content text DEFAULT NULL, p_theme text DEFAULT NULL,
  p_effect text DEFAULT NULL, p_sticker text DEFAULT NULL, p_kind text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_writing boolean;
  v_answer jsonb;
BEGIN
  SELECT c.retro_id INTO v_retro_id FROM public.retro_cards c
  WHERE c.id = p_card_id AND c.author_id = auth.uid();
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  -- The phase holds until this is saved.
  SELECT r.phase = 'write' INTO v_writing FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase IN ('review', 'write', 'group') AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This card can no longer be changed: the retro has moved on' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;

  UPDATE public.retro_cards c SET
    content = COALESCE(p_content, c.content),
    theme = COALESCE(p_theme, c.theme),
    effect = CASE WHEN v_writing THEN COALESCE(p_effect, c.effect) ELSE c.effect END,
    sticker = CASE WHEN v_writing THEN COALESCE(p_sticker, c.sticker) ELSE c.sticker END,
    kind = CASE WHEN v_writing THEN COALESCE(p_kind, c.kind) ELSE c.kind END
  WHERE c.id = p_card_id AND c.author_id = auth.uid()
  RETURNING jsonb_build_object('content', c.content, 'theme', c.theme, 'effect', c.effect, 'sticker', c.sticker, 'kind', c.kind)
  INTO v_answer;
  IF v_answer IS NULL THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION public.save_card(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_card(uuid, text, text, text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Same here
-- ---------------------------------------------------------------------------

-- Says how it should be, not "the other way round": repeated or asked by two tabs, it
-- counts once. Answers with the total and the caller's own signal.
CREATE OR REPLACE FUNCTION public.set_same_here(p_card_id uuid, p_on boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_answer jsonb;
BEGIN
  SELECT c.retro_id INTO v_retro_id FROM public.retro_cards c WHERE c.id = p_card_id;
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase = 'discuss' AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This is only open during the discussion' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.retro_cards c WHERE c.id = p_card_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;

  -- One after the other, so that a total belongs to its number.
  PERFORM pg_advisory_xact_lock(hashtextextended('retro_signals:' || v_retro_id, 0));
  IF p_on THEN
    INSERT INTO public.retro_card_same (card_id, user_id, retro_id) VALUES (p_card_id, auth.uid(), v_retro_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.retro_card_same s WHERE s.card_id = p_card_id AND s.user_id = auth.uid();
  END IF;
  SELECT jsonb_build_object('card_id', p_card_id, 'total', count(*), 'mine', COALESCE(bool_or(s.user_id = auth.uid()), false),
    'rev', nextval('public.retro_signals_rev'))
  INTO v_answer
  FROM public.retro_card_same s WHERE s.card_id = p_card_id;
  RETURN v_answer;
END;
$$;

-- Writes the totals that changed on their cards, from where the change feed takes them
-- to everybody. Called a moment after a signal: what came in between goes out together,
-- and whoever calls next finds nothing left to do. It can only say what is true.
CREATE OR REPLACE FUNCTION public.publish_same_here(p_retro_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cards integer;
BEGIN
  IF NOT public.takes_part_in_retro(p_retro_id, auth.uid()) THEN
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('retro_signals:' || p_retro_id, 0));
  UPDATE public.retro_cards c SET same_here = x.total, same_rev = nextval('public.retro_signals_rev')
  FROM (SELECT k.id, count(s.user_id)::integer AS total
        FROM public.retro_cards k LEFT JOIN public.retro_card_same s ON s.card_id = k.id
        WHERE k.retro_id = p_retro_id GROUP BY k.id) x
  WHERE c.id = x.id AND c.same_here <> x.total;
  GET DIAGNOSTICS v_cards = ROW_COUNT;
  RETURN v_cards;
END;
$$;
REVOKE ALL ON FUNCTION public.set_same_here(uuid, boolean), public.publish_same_here(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_same_here(uuid, boolean), public.publish_same_here(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. The author, for one discussion
-- ---------------------------------------------------------------------------

-- Only one's own card, only while it is the topic, only in the visit that was on the
-- screen when the question was answered.
CREATE OR REPLACE FUNCTION public.reveal_myself(p_card_id uuid, p_visit timestamptz)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retro_id uuid;
  v_group_id uuid;
  v_topic uuid;
BEGIN
  SELECT c.retro_id, c.group_id INTO v_retro_id, v_group_id FROM public.retro_cards c
  WHERE c.id = p_card_id AND c.author_id = auth.uid();
  IF NOT FOUND OR NOT public.takes_part_in_retro(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  SELECT r.current_discussion_card_id INTO v_topic FROM public.retros r
  WHERE r.id = v_retro_id AND r.phase = 'discuss' AND r.phase_started_at = p_visit AND r.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This discussion is over' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF v_topic IS DISTINCT FROM p_card_id AND NOT EXISTS (
       SELECT 1 FROM public.retro_cards t WHERE t.id = v_topic AND t.group_id = v_group_id) THEN
    RAISE EXCEPTION 'This card is not being discussed right now' USING ERRCODE = '42501', HINT = 'phase';
  END IF;
  IF NOT public.still_takes_part(v_retro_id, auth.uid()) THEN
    RAISE EXCEPTION 'Card not found' USING ERRCODE = '42501';
  END IF;
  UPDATE public.retro_cards c SET shown_author = c.author_id
  WHERE c.id = p_card_id AND c.author_id = auth.uid();
  RETURN auth.uid();
END;
$$;
REVOKE ALL ON FUNCTION public.reveal_myself(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reveal_myself(uuid, timestamptz) TO authenticated;

-- Together with the change that ends the discussion, whoever makes it.
CREATE OR REPLACE FUNCTION public.take_shown_authors_off()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.phase = 'discuss' AND (NEW.phase, NEW.phase_started_at, NEW.archived_at) IS DISTINCT FROM (OLD.phase, OLD.phase_started_at, OLD.archived_at) THEN
    UPDATE public.retro_cards c SET shown_author = NULL WHERE c.retro_id = NEW.id AND c.shown_author IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.take_shown_authors_off() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER take_shown_authors_off
  AFTER UPDATE ON public.retros
  FOR EACH ROW EXECUTE FUNCTION public.take_shown_authors_off();

-- ---------------------------------------------------------------------------
-- 6. What this database offers
-- ---------------------------------------------------------------------------

-- As in 080, with the parts of 086 to 088: each is there once its function is.
CREATE OR REPLACE FUNCTION public.playful_offers()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(x.part ORDER BY x.part) FILTER (WHERE to_regprocedure(x.needs) IS NOT NULL), '{}')
  FROM (VALUES ('mood', 'public.retro_mood(uuid)'), ('themes', 'public.board_cards_themed(uuid)'),
    ('reactions', 'public.card_reactions(uuid, uuid[])'), ('polls', 'public.polls_of_retro(uuid)'),
    ('looks', 'public.save_card(uuid, text, text, text, text, text)'), ('same_here', 'public.set_same_here(uuid, boolean)'),
    ('own_name', 'public.reveal_myself(uuid, timestamptz)'), ('blind_votes', 'public.my_counted_retro_ids()'),
    ('volunteer', 'public.volunteer_for_action(uuid)')) AS x (part, needs)
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
