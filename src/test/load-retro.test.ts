import { beforeEach, describe, expect, it } from 'vitest'
import { loadRetro } from '@/lib/load-retro'

// Answers like the database: some rows only show once the caller takes part.
const db = { access: [] as object[], takesPart: false, retro: { id: 'r1' } as object | null }
const log: string[] = []
let running = 0
let rounds = 0

const answer = (name: string, data: () => unknown) => {
  log.push(name)
  if (running++ === 0) rounds++
  const result = new Promise<{ data: unknown }>((resolve) => setTimeout(() => { const now = data(); running--; resolve({ data: now }) }, 5))
  return Object.assign(result, { maybeSingle: () => result })
}
const mine = (rows: unknown[]) => () => (db.takesPart ? rows : [])
const client = {
  rpc: (name: string) => (name === 'check_retro_access' ? answer(name, () => db.access) : answer(name, mine([{ id: 'c1' }]))),
  from: (table: string) => ({
    select: () => ({ eq: () => answer(table, () => db.retro && {
      ...db.retro,
      ...Object.fromEntries(['retro_participants', 'retro_groups', 'retro_votes', 'action_items'].map((t) => [t, mine([{ id: t, user_id: 'me' }])()])),
    }) }),
    upsert: (row: object, options: object) => answer(`join ${JSON.stringify(row)} ${JSON.stringify(options)}`, () => { db.takesPart = true; return null }),
  }),
}
const load = () => loadRetro(client as never, 'r1', 'me')
const joins = () => log.filter((l) => l.startsWith('join'))

beforeEach(() => { log.length = 0; running = 0; rounds = 0; Object.assign(db, { access: [{ team_name: 'Team', is_team_member: true }], takesPart: true, retro: { id: 'r1' } }) })

describe('loadRetro', () => {
  it('needs one round trip and writes nothing for somebody who takes part', async () => {
    const result = await load()
    expect(result).toMatchObject({ status: 'open', cards: [{ id: 'c1' }], votes: [{ id: 'retro_votes' }], actionItems: [{ id: 'action_items' }] })
    // The row of the retro alone, as realtime and the poll deliver it.
    expect((result as { retro: object }).retro).toEqual({ id: 'r1' })
    expect(rounds).toBe(1)
    expect(log).toHaveLength(3)
    expect(joins()).toEqual([])
  })

  it('makes a team member a participant before reading what only participants see', async () => {
    db.takesPart = false
    expect(await load()).toMatchObject({ status: 'open', participants: [{ user_id: 'me' }], cards: [{ id: 'c1' }], groups: [{ id: 'retro_groups' }] })
    expect(joins()).toEqual(['join {"retro_id":"r1","user_id":"me","online":true} {"onConflict":"retro_id,user_id","ignoreDuplicates":true}'])
    expect(rounds).toBe(3)
  })

  it.each([
    ['finished', { phase: 'summary', archived_at: null }],
    ['archived', { phase: 'discuss', archived_at: '2026-01-01T00:00:00Z' }],
  ])('shows a retro that is %s without making anybody a participant, in one round trip', async (_, state) => {
    db.takesPart = false
    db.retro = { id: 'r1', ...state }
    expect(await load()).toMatchObject({ status: 'open', retro: { id: 'r1', ...state }, participants: [] })
    expect(joins()).toEqual([])
    expect(rounds).toBe(1)
  })

  it.each(['lobby', 'review', 'write', 'group', 'vote', 'discuss'])('takes a team member in while the retro is in %s', async (phase) => {
    db.takesPart = false
    db.retro = { id: 'r1', phase, archived_at: null }
    expect(await load()).toMatchObject({ status: 'open', participants: [{ user_id: 'me' }] })
    expect(joins()).toHaveLength(1)
  })

  it('gives somebody outside the team the name of the team only, and does not add them', async () => {
    db.access = [{ team_name: 'Team', is_team_member: false }]
    expect(await load()).toEqual({ status: 'not-a-member', teamName: 'Team' })
    expect(joins()).toEqual([])
  })

  it.each([['an unknown retro', { access: [] }], ['a retro that cannot be read', { retro: null }]])('gives nothing for %s', async (_, state) => {
    Object.assign(db, state)
    expect(await load()).toEqual({ status: 'not-found' })
  })
})
