// @vitest-environment node
/**
 * CR-09: a phase, timer or discussion card write counts as done only when the
 * database names the one row it changed. The real server actions; the test
 * answers for the database, also in ways it should never answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adjustPhaseTimer, advancePhase, goToPreviousPhase, setDiscussionCard } from '@/app/actions/retro'

const [RETRO, MOD, CARD] = [100, 1, 50].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const db = vi.hoisted(() => ({ retro: {} as object, answer: {} as object }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: MOD } } }) },
    from: () => {
      const query: Record<string, unknown> = { single: async () => ({ data: db.retro, error: null }) }
      for (const name of ['eq', 'is']) query[name] = () => query
      let writing = false
      query.update = () => { writing = true; return query }
      query.select = () => (writing ? Object.assign(Promise.resolve(db.answer), query) : query)
      return query
    },
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const START = '2026-01-01T10:00:00.000Z'
const actions = {
  advance: ['write', () => advancePhase(RETRO, 'write', START), { success: true, nextPhase: 'group' }, { success: true, stale: true }],
  back: ['group', () => goToPreviousPhase(RETRO, 'group', START), { success: true, previousPhase: 'write' }, { success: true, stale: true }],
  timer: ['write', () => adjustPhaseTimer(RETRO, 5, START), { success: true }, { error: expect.stringMatching(/changed in the meantime/) }],
  card: ['discuss', () => setDiscussionCard(RETRO, CARD, START), { success: true }, { error: expect.stringMatching(/changed in the meantime/) }],
} as const

describe.each(Object.entries(actions))('%s', (_name, [phase, act, done, stale]) => {
  beforeEach(() => {
    db.retro = { id: RETRO, phase, phase_started_at: START, moderator_id: MOD, created_by: MOD, config: {}, team_id: null }
  })

  it('guard: one changed row is a success', async () => {
    db.answer = { data: [{ id: RETRO }], error: null }
    expect(await act()).toEqual(done)
  })
  it('guard: no changed row means that somebody was faster', async () => {
    db.answer = { data: [], error: null }
    expect(await act()).toEqual(stale)
  })
  it('guard: an error is passed on', async () => {
    db.answer = { data: null, error: { message: 'no' } }
    expect(await act()).toEqual({ error: 'no' })
  })
  it.each([
    ['null', { data: null, error: null }],
    ['nothing', { error: null }],
    ['something that is no list', { data: { id: RETRO }, error: null }],
    ['more than one row', { data: [{ id: RETRO }, { id: RETRO }], error: null }],
  ])('%s proves nothing: neither done nor stale', async (_what, answer) => {
    db.answer = answer
    const result = await act()
    expect(result).toEqual({ error: expect.stringMatching(/not be confirmed/) })
  })
})
