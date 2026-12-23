// @vitest-environment node
/** createVote and removeVote against a recorded Supabase query builder. Synthetic data. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createVote, removeVote } from '@/app/actions/vote'

const id = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`
const [RETRO, CARD, VOTE, MINE, OTHERS] = [1, 2, 3, 4, 5].map(id)
const db = vi.hoisted(() => ({ calls: [] as [string, string, unknown[]][], vote: {} as object, participant: {} as object, deleted: {} as object }))

vi.mock('@/lib/ratelimit', () => ({ voteRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    from: (table: string) => {
      const used: string[] = []
      const answer = () => (used.includes('delete') ? db.deleted : table === 'retro_participants' ? db.participant : db.vote)
      const chain: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok) }
      for (const m of ['select', 'insert', 'delete', 'eq', 'single', 'maybeSingle'])
        chain[m] = (...args: unknown[]) => { used.push(m); db.calls.push([table, m, args]); return chain }
      return chain
    },
  }),
}))
const inserted = () => db.calls.find(([, m]) => m === 'insert')?.[2][0]
const deletes = () => db.calls.filter(([, m]) => m === 'delete').length

beforeEach(() => {
  db.calls = []
  db.vote = { data: { retro_id: RETRO, participant_id: MINE }, error: null }
  db.participant = { data: { id: MINE }, error: null }
  db.deleted = { error: null }
})

describe('createVote', () => {
  it('saves the vote under the id it is shown with', async () => {
    await createVote(RETRO, CARD, VOTE)
    expect(inserted()).toEqual({ id: VOTE, retro_id: RETRO, card_id: CARD, participant_id: MINE })
  })
  it('still works without one, for pages opened before', async () => {
    await createVote(RETRO, CARD)
    expect(inserted()).toEqual({ retro_id: RETRO, card_id: CARD, participant_id: MINE })
  })
  it('refuses an invalid id', async () => {
    expect(await createVote(RETRO, CARD, 'x')).toEqual({ error: 'Invalid ID' })
    expect(db.calls).toEqual([])
  })
})

describe('removeVote', () => {
  it('removes a vote of one\'s own', async () => {
    expect(await removeVote(VOTE)).toEqual({ success: true })
    expect(deletes()).toBe(1)
  })
  it('a vote that is not there needs no removal', async () => {
    db.vote = { data: null, error: null }
    expect(await removeVote(VOTE)).toEqual({ success: true })
    expect(deletes()).toBe(0)
  })
  it('a failed lookup is not taken for a vote that is not there', async () => {
    db.vote = { data: null, error: { message: 'upstream timeout' } }
    expect(await removeVote(VOTE)).toEqual({ error: 'upstream timeout' })
  })
  it('leaves other people\'s votes alone', async () => {
    db.vote = { data: { retro_id: RETRO, participant_id: OTHERS }, error: null }
    expect(await removeVote(VOTE)).toEqual({ error: 'Not authorized' })
    expect(deletes()).toBe(0)
  })
})
