// @vitest-environment node
/** One word for the sprint on the server: checked before the database is asked, told to the others once per moment. Synthetic data. */
import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/retro/[id]/word/route'
import { TOGETHER_MS } from '@/lib/engagement/together'

const h = vi.hoisted(() => ({ rpc: vi.fn(), later: [] as (() => Promise<void>)[] }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: h.rpc }) }))
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (f: () => Promise<void>) => { h.later.push(f) } }))

const RETRO = '00000000-0000-4000-8000-0000000000aa'
const post = (body: unknown, { id = RETRO, origin = 'http://localhost' }: { id?: string; origin?: string | null } = {}) =>
  POST(new NextRequest(`http://localhost/api/retro/${id}/word`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: origin ? { origin } : {} }), { params: Promise.resolve({ id }) })
beforeEach(() => { h.rpc.mockReset(); h.later.length = 0 })

it.each([['no JSON', '{'], ['null', 'null'], ['no word', {}], ['a word that is none', { word: 'angry' }], ['a name every object has', { word: 'toString' }], ['a list', { word: ['calm'] }]])('refuses %s without asking the database', async (_, body) => {
  expect((await post(body)).status).toBe(400)
  expect(h.rpc).not.toHaveBeenCalled()
})
it('refuses another site and an address that is none', async () => {
  expect((await post({ word: 'calm' }, { origin: 'https://elsewhere.test' })).status).toBe(403)
  expect((await post({ word: 'calm' }, { id: 'x' })).status).toBe(400)
  expect(h.rpc).not.toHaveBeenCalled()
})
it('answers at once and tells the others afterwards', async () => {
  vi.useFakeTimers()
  const saved = { open: true, mine: 'calm', words: { rev: 3, counts: { calm: 2 } } }
  h.rpc.mockResolvedValue({ data: saved, error: null })
  const response = await post({ word: 'calm' })
  expect([response.status, await response.json()]).toEqual([200, saved])
  expect(h.rpc.mock.calls).toEqual([['choose_word', { p_retro_id: RETRO, p_word: 'calm' }]])
  const done = h.later[0]()
  await vi.advanceTimersByTimeAsync(TOGETHER_MS); await done
  expect(h.rpc.mock.calls.slice(1)).toEqual([['publish_words', { p_retro_id: RETRO }]])
  vi.useRealTimers()
})
it('says why when it is too late, and that it may be tried again without an answer', async () => {
  h.rpc.mockResolvedValue({ data: null, error: { message: 'The retro has started', hint: 'phase', code: '42501', details: 'internal' } })
  const late = await post({ word: 'calm' })
  expect([late.status, await late.json()]).toEqual([403, { message: 'The retro has started', hint: 'phase', code: '42501' }])
  h.rpc.mockResolvedValue({ data: null, error: { message: 'fetch failed', code: '' } })
  expect((await post({ word: 'calm' })).status).toBe(502)
  expect(h.later).toEqual([])
})
