/**
 * The live channel of a retro: always private, opened again after the server
 * closed it, and what other people send is not trusted. The Supabase client is
 * the real one; the socket and the REST API are played.
 */
import { act, renderHook } from '@testing-library/react'
import { createBrowserClient } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetroRealtime } from '@/hooks/use-retro-realtime'
import { useSameAccount } from '@/hooks/use-same-account'
import { readTyping } from '@/lib/realtime/retro-channel'
import { usePresenceStore } from '@/lib/store/presence-store'
import { useRetroStore } from '@/lib/store/retro-store'
import { FakeRealtimeSocket, tabs } from './helpers/fake-realtime'

const h = vi.hoisted(() => ({ client: null as unknown, claim: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => h.client }))
vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: h.claim }))
vi.mock('@/lib/heartbeat', () => ({ HEARTBEAT_MS: 60_000, sendHeartbeat: () => () => {} }))

const RETRO = '00000000-0000-4000-8000-0000000000aa'
const [ME, OTHER] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
const CARD = '00000000-0000-4000-8000-0000000000c1'
const retro = (over = {}) => ({ id: RETRO, phase: 'discuss', moderator_id: OTHER, created_by: OTHER, archived_at: null, phase_started_at: null, current_discussion_card_id: null, config: {}, ...over })
const participant = (user: string) => ({ id: `p-${user}`, retro_id: RETRO, user_id: user, joined_at: '2026-01-01T00:00:00Z', online: true })
const card = (over = {}) => ({ id: CARD, retro_id: RETRO, content: 'Text', column_name: 'Start', author_id: null, participant_id: null, group_id: null, author_revealed: false, created_at: '2026-01-01T00:00:00Z', ...over })

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const push = (event: string, payload: unknown) => act(() => FakeRealtimeSocket.last().push(RETRO, event, payload))
const say = (event: string, payload: unknown) => push('broadcast', { type: 'broadcast', event, payload })
const joins = () => FakeRealtimeSocket.sockets.flatMap((s) => s.frames.filter((f) => f.event === 'phx_join'))
const store = () => useRetroStore.getState()
/** Rows of the REST API, by table. */
let rows: Record<string, unknown[]>
let reads: string[]

beforeEach(() => {
  vi.useFakeTimers()
  FakeRealtimeSocket.sockets = []
  h.claim.mockReset().mockResolvedValue({ success: true })
  navigator.sendBeacon = vi.fn(() => true)
  rows = { retros: [retro()], retro_participants: [participant(ME), participant(OTHER)], board_cards: [card()], retro_groups: [], retro_votes: [], action_items: [] }
  reads = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const table = new URL(input instanceof Request ? input.url : String(input)).pathname.split('/').pop()!.replace('board_cards_themed', 'board_cards')
    reads.push(table)
    const list = rows[table] ?? []
    return new Response(JSON.stringify(table === 'retros' ? list[0] : list), { status: 200, headers: { 'content-type': 'application/json', 'content-range': `0-${list.length}/${list.length}` } })
  })
  h.client = createBrowserClient('http://127.0.0.1:54321', 'synthetic-anon-key', {
    isSingleton: false, realtime: { transport: FakeRealtimeSocket as never, reconnectAfterMs: () => 10 },
  })
  useRetroStore.setState({ retro: retro() as never, participants: [participant(ME), participant(OTHER)] as never, cards: [card()] as never })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  store().reset()
})

async function join(onAccessLost?: () => void) {
  const hook = renderHook(() => useRetroRealtime(RETRO, ME, onAccessLost))
  await wait(50)
  push('presence_state', tabs({ mine: ME, one: OTHER }))
  await wait(100)
  return hook
}

describe('opening the channel', () => {
  it('asks for the private channel of the retro, and for no other', async () => {
    const hook = await join()
    expect(joins().map((f) => [f.topic, (f.payload.config as { private: boolean }).private])).toEqual([[`realtime:retro:${RETRO}`, true]])
    hook.unmount()
  })

  it('stays private when it is refused: the poll goes on, no public channel is tried', async () => {
    vi.spyOn(FakeRealtimeSocket.prototype, 'send').mockImplementation(function (this: FakeRealtimeSocket, data: unknown) {
      const [joinRef, ref, topic, event, payload] = JSON.parse(data as string)
      this.frames.push({ ref, topic, event, payload })
      if (event === 'phx_join') setTimeout(() => this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'error', response: { reason: 'Unauthorized: You do not have permissions to read from this Channel topic' } }]) }))
    })
    const hook = renderHook(() => useRetroRealtime(RETRO, ME))
    await wait(30_000)
    expect(joins().length).toBeGreaterThan(1)
    expect(joins().every((f) => (f.payload.config as { private: boolean }).private === true)).toBe(true)
    expect(usePresenceStore.getState().presence).toBe('disconnected')
    expect(reads.filter((t) => t === 'board_cards').length).toBeGreaterThanOrEqual(4)
    hook.unmount()
    vi.restoreAllMocks()
  })

  it('is opened again when the server closed it, and works as before', async () => {
    const hook = await join()
    push('phx_close', {})
    expect(usePresenceStore.getState().presence).toBe('disconnected')
    await wait(4_000)
    expect(joins()).toHaveLength(1)
    await wait(2_000)
    expect(joins()).toHaveLength(2)
    push('presence_state', tabs({ mine: ME, one: OTHER }))
    await wait(100)
    expect(usePresenceStore.getState().presence).toBe('synced')
    expect(store().realtimeChannel?.state).toBe('joined')
    say('typing', { user_id: 'draft-1', draft: { column: 'Start', length: 3 } })
    expect(store().drafts['draft-1']).toEqual({ column: 'Start', length: 3 })
    hook.unmount()
  })

  it('is not opened again after the page has left the retro', async () => {
    const hook = await join()
    push('phx_close', {})
    hook.unmount()
    await wait(20_000)
    expect(joins()).toHaveLength(1)
  })
})

describe('no longer a participant', () => {
  it('tells the page once, and keeps what is on screen until the server answers', async () => {
    const lost = vi.fn()
    const hook = await join(lost)
    expect(lost).not.toHaveBeenCalled()
    rows = { ...rows, retro_participants: [], board_cards: [] } // what the database still shows them
    push('postgres_changes', { ids: [101], data: { type: 'DELETE', schema: 'public', table: 'retro_participants', commit_timestamp: '2026-01-01T00:00:00Z', old_record: { id: `p-${ME}` }, columns: [{ name: 'id', type: 'text' }] } })
    await wait(200)
    expect(lost).toHaveBeenCalledTimes(1)
    expect(store().participants).toHaveLength(2)
    expect(store().cards).toHaveLength(1)
    await wait(25_000)
    expect(lost).toHaveBeenCalledTimes(1)
    hook.unmount()
  })

  it('notices it without the event as well, with the next complete read', async () => {
    const lost = vi.fn()
    const hook = await join(lost)
    rows.retro_participants = [participant(OTHER)]
    await wait(21_000)
    expect(lost).toHaveBeenCalledTimes(1)
    hook.unmount()
  })

  it.each([['finished', { phase: 'summary' }], ['archived', { archived_at: '2026-01-02T00:00:00Z' }]])('who only looks at a retro that is %s stays, and sees changes', async (_what, state) => {
    const lost = vi.fn()
    rows = { ...rows, retros: [retro(state)], retro_participants: [participant(OTHER)] }
    useRetroStore.setState({ retro: retro(state) as never, participants: [participant(OTHER)] as never })
    const hook = await join(lost)
    rows.action_items = [{ id: 'a1', retro_id: RETRO, content: 'do', completed: true, created_at: '2026-01-01T00:00:00Z' }]
    await wait(65_000)
    expect(store().actionItems).toMatchObject([{ id: 'a1' }])
    expect(lost).not.toHaveBeenCalled()
    // Removed from the team: nothing of the retro is there any more, and the page asks again.
    rows = { retros: [], retro_participants: [], board_cards: [], retro_groups: [], retro_votes: [], action_items: [] }
    await wait(65_000)
    expect(lost).toHaveBeenCalled()
    expect(store().participants).toHaveLength(1)
    hook.unmount()
  })

  it('is asked in when the retro they look at comes back from the archive', async () => {
    const lost = vi.fn(), state = { archived_at: '2026-01-02T00:00:00Z' }
    rows = { ...rows, retros: [retro(state)], retro_participants: [participant(OTHER)] }
    useRetroStore.setState({ retro: retro(state) as never, participants: [participant(OTHER)] as never })
    const hook = await join(lost)
    expect(lost).not.toHaveBeenCalled()
    rows.retros = [retro()]
    await wait(65_000)
    expect(lost).toHaveBeenCalled() // the page loads again, and loadRetro() makes them a participant
    hook.unmount()
  })

  it('somebody else leaving changes the list only', async () => {
    const lost = vi.fn()
    const hook = await join(lost)
    rows.retro_participants = [participant(ME)]
    push('postgres_changes', { ids: [101], data: { type: 'DELETE', schema: 'public', table: 'retro_participants', commit_timestamp: '2026-01-01T00:00:00Z', old_record: { id: `p-${OTHER}` }, columns: [{ name: 'id', type: 'text' }] } })
    await wait(21_000)
    expect(store().participants.map((p) => p.user_id)).toEqual([ME])
    expect(lost).not.toHaveBeenCalled()
    hook.unmount()
  })
})

describe('what other people send', () => {
  it('changes neither the phase nor the moderator, whatever it contains', async () => {
    const hook = await join()
    const before = store().retro
    for (const event of ['typing', 'card_sync', 'vote_sync', 'discussion_card', 'card_reveal', 'retros', 'phase'])
      for (const payload of [null, 'x', 7, [], {}, { phase: 'summary', moderator_id: ME, retro: { moderator_id: ME, phase: 'summary' } }, { action: 'insert', card: null }, { action: 'insert', card: { id: 1 } }, { user_id: { a: 1 }, draft: 'x' }, { card_id: 9 }])
        say(event, payload)
    push('presence_diff', { joins: { odd: { metas: [{ phx_ref: 'odd', user_id: { x: 1 }, draft: 5 }] } }, leaves: {} })
    await wait(100)
    expect(store().retro).toBe(before)
    expect(store().cards).toHaveLength(1)
    expect(usePresenceStore.getState().presentUserIds).toEqual([ME, OTHER])
    expect(h.claim).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('a card announced for another retro, with a text and an author, becomes an empty placeholder of this one', async () => {
    const hook = await join()
    say('card_sync', { action: 'insert', card: { id: 'forged', retro_id: 'another', column_name: 'Start', content: 'words', author_id: OTHER, author_revealed: true } })
    expect(store().cards.find((c) => c.id === 'forged')).toMatchObject({ retro_id: RETRO, content: '', author_id: null, author_revealed: false })
    hook.unmount()
  })

  it('an announced discussion card that is not saved goes away again', async () => {
    const hook = await join()
    say('discussion_card', { card_id: 'no such card' })
    expect(store().retro?.current_discussion_card_id).toBeNull()
    say('discussion_card', { card_id: CARD })
    expect(store().retro?.current_discussion_card_id).toBe(CARD)
    await wait(3_700)
    expect(store().retro?.current_discussion_card_id).toBeNull()
    hook.unmount()
  })

  it('and one that is saved costs no extra read', async () => {
    const hook = await join()
    const before = reads.length
    say('discussion_card', { card_id: CARD })
    push('postgres_changes', { ids: [104], data: { type: 'UPDATE', schema: 'public', table: 'retros', commit_timestamp: '2026-01-01T00:00:00Z', record: retro({ current_discussion_card_id: CARD }), old_record: {}, columns: Object.keys(retro()).map((name) => ({ name, type: 'json' })) } })
    await wait(4_500)
    expect(store().retro?.current_discussion_card_id).toBe(CARD)
    expect(reads.length).toBe(before)
    hook.unmount()
  })

  it('a typing signal with an impossible id is not read', () => {
    expect(readTyping({ user_id: 'x'.repeat(65), draft: null })).toBeNull()
  })
})

describe('one account for each page', () => {
  const session = (id: string) => ({ user: { id } })
  let listener: (event: string, session: unknown) => void
  let current: { data: { session: unknown }; error: unknown }
  const reload = vi.fn()
  beforeEach(() => {
    reload.mockReset()
    vi.stubGlobal('location', { ...window.location, reload })
    current = { data: { session: session(ME) }, error: null }
    h.client = { auth: { onAuthStateChange: (fn: typeof listener) => { listener = fn; return { data: { subscription: { unsubscribe: vi.fn() } } } }, getSession: async () => current } }
  })
  const look = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')) })

  it('goes on for the same account, with a new token too', async () => {
    renderHook(() => useSameAccount(ME))
    listener('INITIAL_SESSION', session(ME))
    listener('INITIAL_SESSION', null) // not read yet: says nothing
    listener('TOKEN_REFRESHED', session(ME))
    await look()
    current = { data: { session: null }, error: new Error('no network') }
    await look()
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    ['somebody signs out in another tab', () => listener('SIGNED_OUT', null)],
    ['another account is signed in', () => listener('SIGNED_IN', session(OTHER))],
    ['the tab comes back and finds another account', () => { current = { data: { session: session(OTHER) }, error: null }; return look() }],
    ['the tab comes back and nobody is signed in', () => { current = { data: { session: null }, error: null }; return look() }],
  ])('loads the page again, once, when %s', async (_, happens) => {
    renderHook(() => useSameAccount(ME))
    await happens()
    await look()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
