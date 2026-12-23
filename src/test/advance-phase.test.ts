// @vitest-environment node
/**
 * advancePhase() with a recorded Supabase query builder: the update it sends
 * when leaving the lobby or the review, in particular the retro config.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { advancePhase } from '@/app/actions/retro'

const RETRO_ID = '00000000-0000-4000-8000-0000000000aa'
const PREV_ID = '00000000-0000-4000-8000-0000000000bb'
const MODERATOR = '00000000-0000-4000-8000-000000000001'

type Query = { table: string; calls: [string, unknown[]][]; update?: unknown }
const db = vi.hoisted(() => ({
  queries: [] as Query[],
  results: {} as Record<string, unknown>,
}))

/** Chainable like PostgREST; resolves to the result registered for "<table>.<terminal>". */
function builder(table: string) {
  const query: Query = { table, calls: [] }
  db.queries.push(query)
  const result = (terminal: string) => Promise.resolve(db.results[`${table}.${terminal}`] ?? { data: null, error: null })
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      result(query.update ? 'update' : 'list').then(resolve, reject),
    single: () => result('single'),
    maybeSingle: () => result('maybeSingle'),
    update: (payload: unknown) => {
      query.update = payload
      return chain
    },
  }
  for (const method of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit']) {
    chain[method] = (...args: unknown[]) => {
      query.calls.push([method, args])
      return chain
    }
  }
  return chain
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: MODERATOR } } }) },
    from: (table: string) => builder(table),
    // reviewable_action_items: the same rows the table answers with
    rpc: (name: string) => name === 'board_cards' ? builder('board_cards') : Promise.resolve({ data: ((db.results['action_items.list'] as { data: { id: string }[] | null }).data ?? [{ id: 'ai-1' }]).map((i) => i.id), error: null }),
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const SETTINGS = {
  allowGuests: true,
  voteLimit: 3,
  phaseTimers: { write: 5, vote: 3 },
  customColumns: ['Başla', 'Dur'],
}
const retro = (phase: string, config: unknown) => ({
  id: RETRO_ID,
  team_id: 'team-1',
  phase,
  config,
  moderator_id: MODERATOR,
  created_by: MODERATOR,
  phase_started_at: null,
})
const openItem = { id: 'ai-1', content: 'Sprint planını kısalt', carried_over_from: null, users: { full_name: 'Şükrü' }, retro_id: PREV_ID, card_id: 'card-1' }
const REVIEW = {
  retroName: 'Önceki retro',
  items: [{ id: 'ai-1', content: 'Sprint planını kısalt', assignedToName: 'Şükrü', cardContent: 'Toplantılar uzun', status: 'pending' }],
}

const update = () => db.queries.find((q) => q.update)

beforeEach(() => {
  db.queries = []
  db.results = {
    'retros.maybeSingle': { data: { id: PREV_ID, name: 'Önceki retro', config: {} }, error: null },
    'action_items.list': { data: [openItem], error: null },
    'board_cards.list': { data: [{ id: 'card-1', content: 'Toplantılar uzun' }], error: null },
    'retros.update': { data: [{ id: RETRO_ID }], error: null }, // the row it changed
  }
})

describe('advancePhase: config and phase updates', () => {
  it('does not start a review without the texts of its cards when they cannot be read', async () => {
    db.results['retros.single'] = { data: retro('lobby', SETTINGS), error: null }
    db.results['board_cards.list'] = { data: null, error: { message: 'timeout' } }
    expect(await advancePhase(RETRO_ID, 'lobby')).toHaveProperty('error')
    expect(update()).toBeUndefined()
  })

  it('keeps every existing setting when the lobby adds the action item review', async () => {
    db.results['retros.single'] = { data: retro('lobby', SETTINGS), error: null }

    expect(await advancePhase(RETRO_ID, 'lobby')).toEqual({ success: true, nextPhase: 'review' })

    const { update: payload, calls } = update()!
    expect(payload).toEqual({
      config: { ...SETTINGS, previousActionReview: REVIEW },
      phase: 'review',
      phase_started_at: expect.any(String),
    })
    // Still guarded against a double advance.
    expect(calls).toEqual([
      ['eq', ['id', RETRO_ID]], ['eq', ['phase', 'lobby']],
      // ...and against a later visit of the phase or a new moderator; the changed rows are asked for.
      ['is', ['phase_started_at', null]], ['eq', ['moderator_id', MODERATOR]], ['select', ['id']],
    ])
  })

  it('replaces an earlier review rather than nesting it', async () => {
    const old = { retroName: 'Eski', items: [] }
    db.results['retros.single'] = { data: retro('lobby', { ...SETTINGS, previousActionReview: old }), error: null }

    await advancePhase(RETRO_ID, 'lobby')

    expect(update()!.update).toMatchObject({ config: { ...SETTINGS, previousActionReview: REVIEW } })
  })

  it.each([
    ['no config', null],
    ['a config that is not an object', ['unexpected']],
  ])('starts from an empty config when the retro has %s', async (_label, config) => {
    db.results['retros.single'] = { data: retro('lobby', config), error: null }

    await advancePhase(RETRO_ID, 'lobby')

    expect((update()!.update as { config: unknown }).config).toEqual({ previousActionReview: REVIEW })
  })

  it('leaves the config alone when there is nothing to review', async () => {
    db.results['retros.single'] = { data: retro('lobby', SETTINGS), error: null }
    db.results['action_items.list'] = { data: [], error: null }

    expect(await advancePhase(RETRO_ID, 'lobby')).toEqual({ success: true, nextPhase: 'write' })
    expect(update()!.update).toEqual({ phase: 'write', phase_started_at: expect.any(String) })
  })

  it('blocks leaving the review while an item is pending, and continues once all are decided', async () => {
    db.results['retros.single'] = { data: retro('review', { ...SETTINGS, previousActionReview: REVIEW }), error: null }
    expect(await advancePhase(RETRO_ID, 'review')).toEqual({ error: 'Review all action items before continuing' })
    expect(update()).toBeUndefined()

    const decided = { ...REVIEW, items: [{ ...REVIEW.items[0], status: 'done' }] }
    db.results['retros.single'] = { data: retro('review', { ...SETTINGS, previousActionReview: decided }), error: null }
    expect(await advancePhase(RETRO_ID, 'review')).toEqual({ success: true, nextPhase: 'write' })
    expect(update()!.update).toEqual({ phase: 'write', phase_started_at: expect.any(String) })
  })
})
