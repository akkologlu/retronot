/** Voting: every vote is announced to the others at once and saved by a request of its own. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import VotePhase from '@/components/retro/phases/vote-phase'
import { useRetroStore } from '@/lib/store/retro-store'

const ME = 'u1'
const h = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn(), error: vi.fn(), warning: vi.fn(), send: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: ME } } }) } }) }))
vi.mock('@/lib/votes', () => ({ saveVote: (_: unknown, vote: object) => h.create(vote), deleteVote: (_: unknown, id: string) => h.remove(id) }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/components/retro/phase-timer', () => ({ default: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.error, warning: h.warning } }))

const store = () => useRetroStore.getState()
const row = (id: string) => ({ id, retro_id: 'r1', card_id: 'c1', participant_id: 'p1', created_at: '2026-01-01T00:00:00Z' })
const sent = () => h.send.mock.calls.map(([m]) => m)
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
/** A request that is answered when the test says so. */
const held = (mock: typeof h.create) => {
  let answer!: (value: unknown) => void
  mock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  return { answer: (value: unknown) => act(async () => answer(value)), fail: () => act(async () => answer(null)) }
}
const open = async (votes: object[] = []) => {
  store().reset()
  useRetroStore.setState({
    retro: { id: 'r1', phase: 'vote', moderator_id: 'u2', created_by: 'u2', config: { voteLimit: 3 }, template_type: 'start-stop-continue' } as never,
    participants: [{ id: 'p1', user_id: ME }] as never,
    cards: [{ id: 'c1', retro_id: 'r1', content: 'One', column_name: 'Start', group_id: null, created_at: '2026-01-01T00:00:00Z' }] as never,
    votes: votes as never,
    realtimeChannel: { send: h.send } as never,
  })
  await act(async () => { render(<VotePhase />) })
}

beforeEach(() => { Object.values(h).forEach((m) => m.mockReset()) })
afterEach(() => { cleanup(); store().reset() })

describe('a vote', () => {
  it('is announced before it is saved, without saying who voted, and keeps its id', async () => {
    await open()
    const request = held(h.create)
    await click('Add a vote')
    const [{ id }] = store().votes
    expect(sent()).toEqual([{ type: 'broadcast', event: 'vote_sync', payload: { action: 'insert', id, card_id: 'c1' } }])
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id, retro_id: 'r1', card_id: 'c1', participant_id: 'p1' }))
    await request.answer({ vote: row(id) })
    expect(store().votes).toEqual([row(id)])
    expect(sent()).toHaveLength(1)
  })
  it('that is refused disappears here and for the others, with the reason', async () => {
    await open()
    const request = held(h.create)
    await click('Add a vote')
    const [{ id }] = store().votes
    await request.answer({ error: 'Voting is not open right now' })
    expect(store().votes).toEqual([])
    expect(sent()[1].payload).toEqual({ action: 'delete', id })
    expect(h.error).toHaveBeenCalledWith('Voting is not open right now')
  })
  it('without an answer stays until a read decides', async () => {
    await open()
    const request = held(h.create)
    await click('Add a vote')
    await request.fail()
    expect(store().votes).toHaveLength(1)
    expect(h.warning).toHaveBeenCalledOnce()
    act(() => store().applyVoteSnapshot([], Date.now()))
    expect(store().votes).toHaveLength(1)
    act(() => store().applyVoteSnapshot([], Date.now() + 60_000))
    expect(store().votes).toEqual([])
  })
  it('that waits long for its answer is not removed by a read meanwhile', async () => {
    await open()
    held(h.create)
    await click('Add a vote')
    act(() => store().applyVoteSnapshot([], Date.now() + 60_000))
    expect(store().votes).toHaveLength(1)
  })
  it('taken back before it was saved does not return with the answer, its row or a read', async () => {
    await open()
    const request = held(h.create), removal = held(h.remove)
    await click('Add a vote')
    const [{ id }] = store().votes
    await click('Remove a vote')
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(id)
    await request.answer({ vote: row(id) })
    act(() => { store().addVote(row(id)); store().applyVoteSnapshot([row(id)], Date.now() + 60_000) })
    expect(store().votes).toEqual([])
    await removal.answer({ success: true })
    expect(store().votes).toEqual([])
    expect(sent().map((m) => m.payload.action)).toEqual(['insert', 'delete'])
  })
  it('that could not be taken back returns here and for the others', async () => {
    await open([row('v1')])
    const removal = held(h.remove)
    await click('Remove a vote')
    expect(store().votes).toEqual([])
    await removal.answer({ error: 'no' })
    expect(store().votes).toEqual([row('v1')])
    expect(sent().map((m) => m.payload)).toEqual([{ action: 'delete', id: 'v1' }, { action: 'insert', id: 'v1', card_id: 'c1' }])
    expect(h.error).toHaveBeenCalledWith('Failed to remove vote')
  })
  it('answered after this retro was left changes nothing in the next one', async () => {
    await open()
    const request = held(h.create)
    await click('Add a vote')
    const [{ id }] = store().votes
    act(() => { store().reset(); useRetroStore.setState({ retro: { id: 'r2' } as never }) })
    await request.answer({ vote: row(id) })
    expect(store().votes).toEqual([])
  })
})
