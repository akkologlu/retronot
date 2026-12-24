/** Migration 071: a card sent while people wrote is saved although writing has just ended, and nothing else is. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCard } from '@/app/actions/card'
import { api, CUR, MEMBER, MOD, OUTSIDER, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ cardRatelimit: { limit: async () => ({ success: true }) } }))

const file = (name: string) => fs.readFileSync(`supabase/${name}`, 'utf8').replace(/^(BEGIN|COMMIT);$/gm, '')
const [UP, DOWN] = [file('migrations/071_cards_on_their_way.sql'), file('operations/rollback_071_cards_on_their_way.sql')]
const CARD = '00000000-0000-4000-8000-000000000710'
const OVER = { error: 'The writing phase ended before your card was saved.', writingOver: true }

let db: PgReviewDb
beforeAll(async () => { h.db = db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(() => reset(db))

/** The retro moved to `phase` this many seconds ago. */
const since = (phase: string, seconds: number | null) => db.sql(`
  UPDATE retros SET phase = '${phase}', phase_started_at = ${seconds === null ? 'NULL' : `now() - interval '${seconds} seconds'`} WHERE id = '${CUR}'`)
const add = (user = MEMBER) => { db.user = user; return createCard(CUR, 'on its way', 'x', CARD) }

describe('a card that arrives', () => {
  it.each<[string, number | null]>([['write', 0], ['write', 3600], ['write', null], ['group', 0], ['group', 10], ['group', -3]])('in "%s" after %s seconds is saved', async (phase, seconds) => {
    await since(phase, seconds)
    expect(await add()).toMatchObject({ card: { id: CARD, content: 'on its way', author_id: MEMBER } })
    const seen = (await api(db, MOD).rpc('board_cards', { p_retro_id: CUR })).data as { id: string; content: string; author_id: null }[]
    expect(seen.find((c) => c.id === CARD)).toMatchObject({ content: phase === 'group' ? 'on its way' : '', author_id: null })
  })
  it.each<[string, number | null]>([['group', 16], ['group', 3600], ['group', -60], ['group', null], ['vote', 1], ['discuss', 1], ['summary', 1], ['lobby', 1], ['review', 1]])('in "%s" after %s seconds is not', async (phase, seconds) => {
    await since(phase, seconds)
    expect(await add()).toEqual(OVER)
    expect((await db.rows('retro_cards')).filter((c) => c.id === CARD)).toEqual([])
  })
  it('from somebody who does not take part, or in the name of somebody else, is refused as before', async () => {
    await since('group', 1)
    expect(await add(OUTSIDER)).toHaveProperty('error')
    expect((await api(db, MEMBER).from('retro_cards').insert({ retro_id: CUR, content: 'x', column_name: 'x', author_id: MOD })).error).toMatchObject({ code: '42501' })
  })
})

describe('undoing and repeating', () => {
  it('the undo gives the rule of 051 back, 071 after it is the same again, and no data changes', async () => {
    const c = await db.pool.connect()
    const rule = async () => (await c.query(`SELECT pg_get_expr(polwithcheck, polrelid) r FROM pg_policy WHERE polrelid = 'public.retro_cards'::regclass AND polcmd = 'a'`)).rows
    const data = async () => (await c.query(`SELECT md5(coalesce(string_agg(t::text, '' ORDER BY t::text), '')) h FROM retro_cards t`)).rows
    try {
      await c.query('BEGIN')
      const [with071, before] = [await rule(), await data()]
      expect(with071).toHaveLength(1)
      await c.query(DOWN); await c.query(DOWN)
      expect((await rule())[0].r).not.toMatch(/group|15/)
      expect((await rule())[0].r).toMatch(/= 'write'/)
      await c.query(UP); await c.query(UP)
      expect(await rule()).toEqual(with071)
      expect(await data()).toEqual(before)
    } finally { await c.query('ROLLBACK'); c.release() }
  })
})
