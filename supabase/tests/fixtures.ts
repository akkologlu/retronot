/** Two teams, a finished retro each, and two retros of one team reviewing the same three actions. */
import { deleteVote, saveVote } from '@/lib/votes'
import type { PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const [MOD, MEMBER, OUTSIDER] = [id(1), id(2), id(3)]
export const [TEAM, OTHER_TEAM] = [id(10), id(11)]
/** NEXT is moderated by MEMBER; FOREIGN belongs to the other team; OPEN is still in its lobby. */
export const [PREV, CUR, NEXT, FOREIGN, OPEN] = [id(20), id(21), id(22), id(23), id(24)]
export const [A, B, C] = [id(41), id(42), id(43)]
/** An action of FOREIGN, and one of OPEN. */
export const [X, UNFINISHED] = [id(44), id(45)]

export const settings = { voteLimit: 3, customColumns: ['Başla'], somethingNew: { kept: true } }
export type Review = { previousActionReview: { retroName: string; items: { id: string; status: string }[] } }
export const review = (items: Record<string, string>) => ({
  ...settings,
  previousActionReview: {
    retroName: 'Previous',
    items: Object.entries(items).map(([item, status]) => ({ id: item, content: item, assignedToName: null, cardContent: null, status })),
  },
})
export const pending = () => review({ [A]: 'pending', [B]: 'pending', [C]: 'pending' })
export const retro = (retroId: string, team_id: string, phase: string, by: string, config: object = settings) => ({
  id: retroId, team_id, name: retroId, template_type: 'x', phase, created_by: by, moderator_id: by, config,
})

export async function reset(db: PgReviewDb) {
  await db.clear()
  db.user = MOD
  await db.seed('users', [MOD, MEMBER, OUTSIDER].map((u, i) => ({ id: u, email: `u${i}@example.test`, full_name: `U${i}` })))
  await db.seed('teams', [{ id: TEAM, name: 'T', owner_id: MOD }, { id: OTHER_TEAM, name: 'O', owner_id: OUTSIDER }])
  await db.seed('team_members', [[TEAM, MOD], [TEAM, MEMBER], [OTHER_TEAM, OUTSIDER]].map(([team_id, user_id]) => ({ team_id, user_id })))
  await db.seed('retros', [
    { ...retro(PREV, TEAM, 'summary', MOD), name: 'Previous' }, retro(FOREIGN, OTHER_TEAM, 'summary', OUTSIDER), retro(OPEN, TEAM, 'lobby', MOD),
    retro(CUR, TEAM, 'review', MOD, pending()), retro(NEXT, TEAM, 'review', MEMBER, pending()),
  ])
  await db.seed('retro_participants', [CUR, NEXT].flatMap((retro_id) => [MOD, MEMBER].map((user_id) => ({ retro_id, user_id }))))
  await db.seed('action_items', [
    ...[A, B, C].map((a) => ({ id: a, retro_id: PREV, content: a, assigned_to_user_id: MEMBER, due_date: '2026-01-10' })),
    { id: X, retro_id: FOREIGN, content: 'secret' }, { id: UNFINISHED, retro_id: OPEN, content: 'open' },
  ])
}

type Failure = { message: string; code?: string } | null
type Answer = Promise<{ data: unknown; error: Failure }>
type Filtered = Answer & { eq: (c: string, v: unknown) => Filtered; select: (c?: string) => Filtered }
export type Api = {
  rpc: (name: string, args: object) => Answer
  from: (table: string) => { insert: (v: object) => Filtered; update: (v: object) => Filtered; delete: () => Filtered; select: (c?: string) => Filtered }
}
/** The API as one user, the way a browser could call it directly. */
export const api = (db: PgReviewDb, user = MOD) => {
  const before = db.user
  db.user = user
  const client = db.client() as unknown as Api
  db.user = before
  return client
}
export const resolver = (db: () => PgReviewDb) => async (item: string, decision: string | null, retroId = CUR, user = MOD) => {
  const { data, error } = await api(db(), user).rpc('resolve_previous_action_item', { p_retro_id: retroId, p_item_id: item, p_decision: decision })
  return { data: data as { status: string; applied: boolean; conflict: boolean; config: Review } | null, error }
}
export const statusOf = async (db: PgReviewDb, item: string, retroId = CUR) =>
  ((await db.rows('retros')).find((r) => r.id === retroId)!.config as Review).previousActionReview.items.find((i) => i.id === item)?.status
export const actionOf = async (db: PgReviewDb, item: string) => (await db.rows('action_items')).find((a) => a.id === item)
export const successorsOf = async (db: PgReviewDb, item: string) => (await db.rows('action_items')).filter((a) => a.carried_over_from === item)
/** Everything a refused request must leave as it was. */
export const everything = async (db: PgReviewDb) => [await db.rows('action_items'), await db.rows('retros')]

/** Voting as the page does it, for the user who is set on the database. */
export const voteActions = (db: () => PgReviewDb) => ({
  createVote: async (retro_id: string, card_id: string) => {
    const own = (await db().rows('retro_participants')).find((p) => p.retro_id === retro_id && p.user_id === db().user)
    const answer = await saveVote(db().client() as never, { id: crypto.randomUUID(), retro_id, card_id, participant_id: (own?.id ?? null) as string, created_at: '' })
    return answer as { vote?: { id: string }; error?: string }
  },
  removeVote: async (id: string) => (await deleteVote(db().client() as never, id)) as { success?: boolean; error?: string },
})

/** More people of TEAM, all of whom take part in these retros. For everything that counts from three answers on. */
export const PEOPLE = Array.from({ length: 6 }, (_, i) => id(501 + i))
export async function crowd(db: PgReviewDb, retros: string[], people = PEOPLE) {
  await db.seed('users', people.map((u, i) => ({ id: u, email: `p${i}@example.test`, full_name: `P${i}` })))
  await db.seed('team_members', people.map((user_id) => ({ team_id: TEAM, user_id })))
  await db.seed('retro_participants', retros.flatMap((retro_id) => people.map((user_id) => ({ retro_id, user_id }))))
}
export const leaveTeam = (db: PgReviewDb, user: string) => db.sql('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [TEAM, user])
/** What a signed-in person and a visitor may do with a table directly. Nothing, for answers that stay private. */
export const rightsOn = async (db: PgReviewDb, table: string) =>
  (await db.sql(`SELECT r || ' ' || p AS x FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
    WHERE has_table_privilege(r, $1, p) OR p IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') AND has_any_column_privilege(r, $1, p)`, [`public.${table}`])).map((r) => r.x)
export const inChangeFeed = async (db: PgReviewDb, table: string) =>
  (await db.sql(`SELECT 1 AS x FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = $1`, [table])).length > 0
