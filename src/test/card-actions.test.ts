// @vitest-environment node
/**
 * createCard and deleteCard against a recorded Supabase query builder: the
 * optional client-generated id, idempotent retries, generic conflicts and
 * deletions that matched no row. All data is synthetic.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCard, deleteCard, updateCardContent } from '@/app/actions/card'

const RETRO = '00000000-0000-4000-8000-0000000000aa'
const OTHER_RETRO = '00000000-0000-4000-8000-0000000000bb'
const CARD_ID = '00000000-0000-4000-8000-0000000000c1'
const ME = '00000000-0000-4000-8000-000000000001'
const SOMEONE = '00000000-0000-4000-8000-000000000002'

type Result = { data: unknown; error: { message: string; code?: string } | null }
type Query = { table: string; calls: [string, unknown[]][] }

const db = vi.hoisted(() => ({
  queries: [] as { table: string; calls: [string, unknown[]][] }[],
  user: null as { id: string } | null,
  limit: vi.fn(),
  insert: { data: null, error: null } as { data: unknown; error: unknown },
  existing: { data: null, error: null } as { data: unknown; error: unknown },
  deleted: { data: [], error: null } as { data: unknown; error: unknown },
}))

function builder(table: string) {
  const query: Query = { table, calls: [] }
  db.queries.push(query)
  const has = (m: string) => query.calls.some(([name]) => name === m)
  const resolve = (): Promise<Result> =>
    Promise.resolve((has('insert') ? db.insert : has('delete') ? db.deleted : db.existing) as Result)
  const chain: Record<string, unknown> = {
    then: (ok: (v: Result) => unknown, fail: (e: unknown) => unknown) => resolve().then(ok, fail),
  }
  for (const method of ['select', 'insert', 'upsert', 'update', 'delete', 'eq', 'single', 'maybeSingle']) {
    chain[method] = (...args: unknown[]) => {
      query.calls.push([method, args])
      return chain
    }
  }
  return chain
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: db.user } }) },
    from: (table: string) => builder(table),
    rpc: (name: string, args: unknown) => { const q = builder(name); db.queries.at(-1)!.calls.push(['rpc', [args]]); return q },
  }),
}))
vi.mock('@/lib/ratelimit', () => ({ cardRatelimit: { limit: (...args: unknown[]) => db.limit(...args) } }))

const row = (over: Record<string, unknown> = {}) => ({
  id: CARD_ID, retro_id: RETRO, author_id: ME, content: 'Ship smaller PRs', column_name: 'Start',
  group_id: null, participant_id: null, author_revealed: false, created_at: '2026-01-01T00:00:00Z', ...over,
})
const duplicate = { data: null, error: { message: 'duplicate key value violates unique constraint "retro_cards_pkey"', code: '23505' } }
const inserted = () => db.queries.find((q) => q.calls.some(([m]) => m === 'insert'))
const insertPayload = () => inserted()?.calls.find(([m]) => m === 'insert')?.[1][0] as Record<string, unknown>
const allMethods = () => db.queries.flatMap((q) => q.calls.map(([m]) => m))

beforeEach(() => {
  db.queries = []
  db.user = { id: ME }
  db.limit.mockReset().mockResolvedValue({ success: true })
  db.insert = { data: row(), error: null }
  db.existing = { data: null, error: null }
  db.deleted = { data: [{ id: CARD_ID }], error: null }
})

describe('createCard with a design', () => {
  const NO_COLUMN = { data: null, error: { message: 'no such column', code: 'PGRST204' } }
  const payloads = () => db.queries.flatMap((q) => q.calls.filter(([m]) => m === 'insert').map(([, a]) => a[0] as Record<string, unknown>))

  it('saves a known design with the card and returns it to its author', async () => {
    const result = await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'on_fire')
    expect(payloads()).toEqual([expect.objectContaining({ id: CARD_ID, theme: 'on_fire' })])
    expect(result).toMatchObject({ card: { id: CARD_ID, theme: 'on_fire' } })
  })
  it.each(['classic', 'nonsense', 'constructor', '', undefined])('does not send %s', async (theme) => {
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, theme)
    expect(payloads()[0]).not.toHaveProperty('theme')
  })
  it('saves the card without it in a database that has no designs yet', async () => {
    db.insert = NO_COLUMN
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'on_fire')
    expect(payloads().map((p) => p.theme)).toEqual(['on_fire', undefined])
  })
  it('does not try again after another error', async () => {
    db.insert = { data: null, error: { message: 'check', code: '23514' } }
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'on_fire')).toHaveProperty('error')
    expect(payloads()).toHaveLength(1)
  })
})

describe('createCard', () => {
  it('keeps the three-argument form: the database assigns the id', async () => {
    const result = await createCard(RETRO, 'Ship smaller PRs', 'Start')
    expect(result).toEqual({ card: row() })
    expect(insertPayload()).toEqual({ retro_id: RETRO, content: 'Ship smaller PRs', column_name: 'Start', author_id: ME })
  })

  it('inserts with the client id, never upserts', async () => {
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)
    expect(insertPayload()).toMatchObject({ id: CARD_ID, author_id: ME })
    expect(allMethods()).not.toContain('upsert')
    expect(allMethods()).not.toContain('update')
  })

  it('stores the id in the canonical lower-case form', async () => {
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID.toUpperCase())
    expect(insertPayload().id).toBe(CARD_ID)
  })

  it.each(['', 'not-a-uuid', `${CARD_ID}x`, "00000000-0000-4000-8000-0000000000c1' OR 1=1"])(
    'rejects the card id %j before touching the database',
    async (bad) => {
      expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', bad)).toEqual({ error: 'Invalid card ID' })
      expect(db.queries).toEqual([])
      expect(db.limit).not.toHaveBeenCalled()
    },
  )

  it('still requires a signed-in user', async () => {
    db.user = null
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'Not authenticated' })
    expect(inserted()).toBeUndefined()
  })

  describe('a card the rules of the database refuse', () => {
    const refused = { data: null, error: { message: 'new row violates row-level security policy for table "retro_cards"', code: '42501' } }
    beforeEach(() => { db.insert = refused })
    it('says that the writing phase is over, if it is', async () => {
      db.existing = { data: { phase: 'group' }, error: null }
      expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'The writing phase ended before your card was saved.', writingOver: true })
    })
    it.each([['the retro is in writing', { phase: 'write' }], ['the retro cannot be read', null]])('names no reason and no rule when %s', async (_, data) => {
      db.existing = { data, error: null }
      expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'Could not save card' })
    })
  })

  it('still applies the rate limit, retries included', async () => {
    db.limit.mockResolvedValue({ success: false })
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'Too many cards. Slow down.' })
    expect(db.limit).toHaveBeenCalledWith(ME)
    expect(inserted()).toBeUndefined()
  })

  it('a retry of a committed insert returns the saved card', async () => {
    db.insert = duplicate
    db.existing = { data: row(), error: null }
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ card: row() })
  })

  it('compares the normalized content', async () => {
    db.insert = duplicate
    db.existing = { data: row(), error: null }
    expect(await createCard(RETRO, '  Ship smaller PRs  ', 'Start', CARD_ID)).toEqual({ card: row() })
  })

  it.each([
    ['another author', { author_id: SOMEONE }],
    ['another retro', { retro_id: OTHER_RETRO }],
    ['other content', { content: 'Something else' }],
    ['another column', { column_name: 'Stop' }],
  ])('a conflicting id owned by %s gets a generic error', async (_name, over) => {
    db.insert = duplicate
    db.existing = { data: row(over), error: null }
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'Could not save card' })
  })

  it('a conflicting id the caller cannot read gets the same generic error', async () => {
    db.insert = duplicate
    db.existing = { data: null, error: null }
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'Could not save card' })
  })

  it('other insert errors are reported as before', async () => {
    db.insert = { data: null, error: { message: 'value too long', code: '22001' } }
    expect(await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID)).toEqual({ error: 'value too long' })
  })
})

describe('deleteCard', () => {
  // Whose card it is, the database decides.
  it('succeeds when a row was deleted', async () => {
    expect(await deleteCard(CARD_ID)).toEqual({ success: true })
    const calls = db.queries[0].calls
    expect(calls).toContainEqual(['eq', ['id', CARD_ID]])
    expect(calls).toContainEqual(['select', ['id']])
  })

  it('reports a deletion that matched no row', async () => {
    db.deleted = { data: [], error: null }
    expect(await deleteCard(CARD_ID)).toEqual({ error: 'Card not found' })
  })

  it('reports a missing result as not found too', async () => {
    db.deleted = { data: null, error: null }
    expect(await deleteCard(CARD_ID)).toEqual({ error: 'Card not found' })
  })

  it('reports database errors', async () => {
    db.deleted = { data: null, error: { message: 'permission denied' } }
    expect(await deleteCard(CARD_ID)).toEqual({ error: 'permission denied' })
  })

  it('rejects an invalid id', async () => {
    expect(await deleteCard('nope')).toEqual({ error: 'Invalid card ID' })
    expect(db.queries).toEqual([])
  })
})

describe('how a card looks', () => {
  const LOOK = { effect: 'wave', sticker: 'coffee', kind: 'unpopular' } as const
  const tries = () => db.queries.flatMap((q) => q.calls.filter(([m]) => m === 'insert').map(([, [r]]) => r as Record<string, unknown>))
  beforeEach(() => { db.queries.length = 0; db.user = { id: ME }; db.limit.mockResolvedValue({ success: true }); db.insert = { data: row(), error: null }; db.existing = { data: null, error: null } })

  it('is saved with the card, in the same request', async () => {
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'on_fire', LOOK)
    expect(db.queries).toHaveLength(1)
    expect(tries()[0]).toMatchObject({ theme: 'on_fire', ...LOOK, content: 'Ship smaller PRs' })
  })
  it('a card without any sends the same as always', async () => {
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'classic', { effect: 'none', sticker: 'none', kind: 'normal' })
    expect(Object.keys(tries()[0]).sort()).toEqual(['author_id', 'column_name', 'content', 'id', 'retro_id'])
  })
  it('what this database does not know never costs the card', async () => {
    db.insert = { data: null, error: { message: 'no such column', code: 'PGRST204' } }
    await createCard(RETRO, 'Ship smaller PRs', 'Start', CARD_ID, 'on_fire', LOOK)
    expect(tries().map((t) => ['theme', 'effect', 'sticker', 'kind'].filter((k) => k in t))).toEqual([['theme', 'effect', 'sticker', 'kind'], ['theme'], []])
  })
  it('is changed with the text, in one request', async () => {
    db.existing = { data: { theme: 'classic', ...LOOK }, error: null }
    expect(await updateCardContent(CARD_ID, 'New text', { theme: 'classic', ...LOOK })).toMatchObject({ success: true, saved: LOOK })
    expect(db.queries.map((q) => [q.table, q.calls[0]])).toEqual([['save_card', ['rpc', [{ p_card_id: CARD_ID, p_content: 'New text', p_theme: 'classic', p_effect: 'wave', p_sticker: 'coffee', p_kind: 'unpopular' }]]]])
  })
  it('somebody else\'s card is not found, whatever is asked', async () => {
    db.existing = { data: null, error: { message: 'x', code: '42501' } }
    expect(await updateCardContent(CARD_ID, 'New text', LOOK)).toEqual({ error: 'Card not found' })
  })
})
