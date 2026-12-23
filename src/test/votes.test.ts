// @vitest-environment node
/** Saving votes: together where possible, in order where it matters. Synthetic data. */
import { beforeEach, describe, expect, it } from 'vitest'
import { deleteVote, saveVote } from '@/lib/votes'

type Request = { what: string; answer: (value: object) => Promise<void> }
let sent: Request[] = []
const flush = () => new Promise((r) => setTimeout(r, 0))
const chain = (what: () => string) => {
  const c: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
      new Promise((resolve) => sent.push({ what: what(), answer: async (v) => { resolve(v); await flush() } })).then(ok, no),
  }
  for (const m of ['select', 'single']) c[m] = () => c
  return c
}
const supabase = {
  from: () => ({
    insert: (row: { id: string }) => chain(() => `insert ${row.id}`),
    delete: () => ({ eq: (_: string, id: string) => chain(() => `delete ${id}`) }),
  }),
} as never
const vote = (id: string) => ({ id, retro_id: 'r', card_id: 'c', participant_id: 'p', created_at: '' })
const names = () => sent.map((r) => r.what)
const ok = { data: {}, error: null, status: 201 }

beforeEach(() => { sent = [] })

describe('saving votes', () => {
  it('several votes go out together', async () => {
    const all = ['a', 'b', 'c'].map((id) => saveVote(supabase, vote(id)))
    await flush()
    expect(names()).toEqual(['insert a', 'insert b', 'insert c'])
    for (const r of [...sent].reverse()) await r.answer(ok)
    expect((await Promise.all(all)).every((r) => r && 'vote' in r)).toBe(true)
  })
  it('a vote is taken back only after it was saved, and does not hold up the others', async () => {
    const all = [saveVote(supabase, vote('a')), deleteVote(supabase, 'a'), deleteVote(supabase, 'old')]
    await flush()
    expect(names()).toEqual(['insert a', 'delete old'])
    await sent[0].answer(ok)
    expect(names()).toEqual(['insert a', 'delete old', 'delete a'])
    for (const r of sent.slice(1)) await r.answer(ok)
    await Promise.all(all)
  })
  it('a vote given for one taken back goes out after it, or the limit would refuse it', async () => {
    const all = [deleteVote(supabase, 'a'), saveVote(supabase, vote('b'))]
    await flush()
    expect(names()).toEqual(['delete a'])
    await sent[0].answer(ok)
    expect(names()).toEqual(['delete a', 'insert b'])
    await sent[1].answer(ok)
    await Promise.all(all)
  })
  it.each([
    ['a refusal is an answer', { data: null, error: { message: 'Voting is not open right now' }, status: 403 }, { error: 'Voting is not open right now' }],
    ['no connection is not', { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 }, null],
    ['nor is a failing gateway', { data: null, error: { message: 'upstream' }, status: 504 }, null],
  ])('%s', async (_, answer, result) => {
    const saved = saveVote(supabase, vote('a'))
    await flush()
    await sent[0].answer(answer)
    expect(await saved).toEqual(result)
    const removed = deleteVote(supabase, 'a')
    await flush()
    await sent[1].answer(answer)
    expect(await removed).toEqual(result)
  })
})
