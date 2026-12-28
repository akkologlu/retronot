// @vitest-environment node
/** "Same here!" on the server: checked before the database is asked, and made known to the others once per moment. Synthetic data. */
import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/retro/[id]/same/route'
import { TOGETHER_MS, untilNextMoment } from '@/lib/engagement/together'

const h = vi.hoisted(() => ({ rpc: vi.fn(), later: [] as (() => Promise<void>)[] }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: h.rpc }) }))
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (f: () => Promise<void>) => { h.later.push(f) } }))

const RETRO = '00000000-0000-4000-8000-0000000000aa', CARD = '00000000-0000-4000-8000-0000000000c1'
const post = (body: unknown, { id = RETRO, origin = 'http://localhost' }: { id?: string; origin?: string | null } = {}) =>
  POST(new NextRequest(`http://localhost/api/retro/${id}/same`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: origin ? { origin } : {} }), { params: Promise.resolve({ id }) })
beforeEach(() => { h.rpc.mockReset(); h.later.length = 0 })

it.each([['no JSON', '{'], ['null', 'null'], ['no card', { on: true }], ['a card that is none', { card_id: 'x', on: true }], ['no yes or no', { card_id: CARD, on: 'yes' }]])('refuses %s without asking the database', async (_, body) => {
  expect((await post(body)).status).toBe(400)
  expect(h.rpc).not.toHaveBeenCalled()
})
it('refuses another site and an address that is none', async () => {
  expect((await post({ card_id: CARD, on: true }, { origin: 'https://elsewhere.test' })).status).toBe(403)
  expect((await post({ card_id: CARD, on: true }, { id: 'x' })).status).toBe(400)
  expect(h.rpc).not.toHaveBeenCalled()
})
it('answers with the total at once and tells the others afterwards', async () => {
  vi.useFakeTimers()
  const saved = { card_id: CARD, total: 3, mine: true, rev: 7 }
  h.rpc.mockResolvedValue({ data: saved, error: null })
  const response = await post({ card_id: CARD, on: true })
  expect([response.status, await response.json()]).toEqual([200, saved])
  expect(h.rpc.mock.calls).toEqual([['set_same_here', { p_card_id: CARD, p_on: true }]])
  const done = h.later[0]()
  await vi.advanceTimersByTimeAsync(TOGETHER_MS); await done
  expect(h.rpc.mock.calls.slice(1)).toEqual([['publish_same_here', { p_retro_id: RETRO }]])
  vi.useRealTimers()
})
it('whoever taps in the same moment waits for the same instant, and never longer than one moment', () => {
  const at = 1_767_225_600_000
  expect(new Set([0, 1, 300, 749].map((ms) => at + ms + untilNextMoment(at + ms))).size).toBe(1)
  for (let ms = 0; ms < 3_000; ms += 13) expect(untilNextMoment(at + ms)).toBeLessThanOrEqual(TOGETHER_MS)
})
it('a refusal says why, and nobody is told anything', async () => {
  h.rpc.mockResolvedValue({ data: null, error: { message: 'Only while a card is discussed', hint: 'late', code: 'P0001', details: 'internal' } })
  const response = await post({ card_id: CARD, on: true })
  expect([response.status, await response.json()]).toEqual([403, { message: 'Only while a card is discussed', hint: 'late', code: 'P0001' }])
  expect(h.later).toEqual([])
})
it('no answer from the database can be tried again', async () => {
  h.rpc.mockResolvedValue({ data: null, error: { message: 'fetch failed', code: '' } })
  expect((await post({ card_id: CARD, on: true })).status).toBe(502)
})
