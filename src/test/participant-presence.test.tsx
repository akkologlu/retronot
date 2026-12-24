/**
 * RN-011: who counts as online, and who takes over from a moderator. The real
 * hook and store with the installed Realtime client; the socket is played by
 * the test. "guard" tests hold already and must keep holding.
 */
import { createBrowserClient } from '@supabase/ssr'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetroRealtime } from '@/hooks/use-retro-realtime'
import { usePresenceStore } from '@/lib/store/presence-store'
import { useRetroStore } from '@/lib/store/retro-store'
import { change, FakeRealtimeSocket, tabs } from './helpers/fake-realtime'

const h = vi.hoisted(() => ({ client: null as unknown, claim: vi.fn(), away: vi.fn(() => true) }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => h.client }))
vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: h.claim }))
vi.mock('@/lib/heartbeat', () => ({ HEARTBEAT_MS: 60_000, sendHeartbeat: () => () => {} }))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [RETRO, RETRO_B, ME, OTHER, THIRD] = [id(100), id(101), id(1), id(2), id(3)]
/** As the server renders it: `online` in the database is set once, at joining, and never cleared. */
const participant = (user_id: string, minute = 0) => ({
  id: `p-${user_id}`, retro_id: RETRO, user_id, online: true, joined_at: `2026-01-01T00:0${minute}:00Z`, users: null,
})
const retro = (more: object = {}) => ({ id: RETRO, created_by: ME, moderator_id: ME, phase: 'write', config: {}, archived_at: null, ...more })
const online = () => useRetroStore.getState().participants.filter((p) => p.online).map((p) => p.user_id)
const push = (event: string, payload: unknown, retroId = RETRO) => act(() => FakeRealtimeSocket.last().push(retroId, event, payload))
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Answers of the REST API; null keeps the request waiting. */
let rest: (table: string) => Promise<unknown> | null
const response = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'content-range': '0-0/0' } })

beforeEach(() => {
  vi.useFakeTimers()
  FakeRealtimeSocket.sockets = []
  h.claim.mockReset().mockResolvedValue({ success: true })
  h.away.mockClear()
  navigator.sendBeacon = h.away // jsdom has none
  rest = () => null
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    const table = new URL(input instanceof Request ? input.url : String(input)).pathname.split('/').pop()!
    return rest(table)?.then(response) ?? new Promise(() => {})
  })
  h.client = createBrowserClient('http://127.0.0.1:54321', 'synthetic-anon-key', {
    isSingleton: false, realtime: { transport: FakeRealtimeSocket as never, reconnectAfterMs: () => 10 },
  })
  useRetroStore.setState({ retro: retro() as never, participants: [participant(ME), participant(OTHER, 1), participant(THIRD, 2)] as never })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useRetroStore.getState().reset()
})

async function join(state: Record<string, string> | null, user = ME) {
  const hook = renderHook(({ retroId }) => useRetroRealtime(retroId, user), { initialProps: { retroId: RETRO } })
  await wait(50)
  expect(FakeRealtimeSocket.last().tracked(RETRO)).toBe(1)
  if (state) push('presence_state', tabs(state))
  return hook
}

describe('online: tabs, refreshes and lost connections', () => {
  it('guard: closing one of two tabs keeps the user online', async () => {
    await join({ mine: ME, one: OTHER, two: OTHER })
    push('presence_diff', { joins: {}, leaves: tabs({ one: OTHER }) })
    await wait(10_000)
    expect(online()).toEqual([ME, OTHER])
  })

  it('a refresh or a short network loss does not take a user out of the count', async () => {
    await join({ mine: ME, one: OTHER })
    push('presence_diff', { joins: {}, leaves: tabs({ one: OTHER }) })
    expect(online()).toEqual([ME, OTHER])
    await wait(2_000)
    push('presence_diff', { joins: tabs({ again: OTHER }), leaves: {} })
    await wait(10_000)
    expect(online()).toEqual([ME, OTHER])
  })

  it('guard: a user who stays away does leave the count', async () => {
    await join({ mine: ME, one: OTHER })
    push('presence_diff', { joins: {}, leaves: tabs({ one: OTHER }) })
    await wait(6_000)
    expect(online()).toEqual([ME])
  })

  it('others do not disappear while everybody reconnects after a shared outage', async () => {
    await join({ mine: ME, one: OTHER, two: THIRD })
    act(() => FakeRealtimeSocket.last().drop())
    await wait(100)
    push('presence_state', tabs({ mine2: ME })) // the first one back
    expect(online()).toEqual([ME, OTHER, THIRD])
    push('presence_diff', { joins: tabs({ one2: OTHER, two2: THIRD }), leaves: {} })
    await wait(10_000)
    expect(online()).toEqual([ME, OTHER, THIRD])
  })

  it('the first presence message, sent before one’s own arrival, does not show the user as offline', async () => {
    await join({})
    expect(online()).toContain(ME)
  })

  it('people who joined earlier do not count as online before presence says so', async () => {
    await join(null) // e.g. the realtime service does not answer
    expect(online()).toEqual([ME])
  })

  it('guard: another retro starts with its own participants', async () => {
    const hook = await join({ mine: ME, one: OTHER })
    hook.rerender({ retroId: RETRO_B })
    act(() => useRetroStore.setState({ retro: retro({ id: RETRO_B }) as never, participants: [participant(ME), participant(THIRD)] as never }))
    await wait(50)
    push('presence_state', tabs({ mine: ME }), RETRO_B)
    push('presence_diff', { joins: tabs({ late: THIRD }), leaves: {} }) // of the retro that was left
    await wait(10_000)
    expect(online()).toEqual([ME])
  })
})

describe('the participant list', () => {
  it('someone who joins while a poll is reading the list stays in it', async () => {
    let answer: (rows: unknown) => void = () => {}
    let reads = 0
    rest = (table) => {
      if (table === 'retros') return Promise.resolve(retro())
      if (table !== 'retro_participants') return null
      // The poll's list was read before THIRD joined; the lookup of the new row answers at once.
      return ++reads === 1 ? new Promise((resolve) => { answer = resolve }) : Promise.resolve(participant(THIRD, 2))
    }
    useRetroStore.setState({ participants: [participant(ME), participant(OTHER, 1)] as never })
    await join({ mine: ME, one: OTHER, new: THIRD })
    expect(reads).toBe(1)
    push('postgres_changes', change('retro_participants', 'INSERT', { id: `p-${THIRD}`, retro_id: RETRO, user_id: THIRD, online: true }))
    await wait(10)
    expect(online()).toEqual([ME, OTHER, THIRD])
    await act(async () => answer([participant(ME), participant(OTHER, 1)]))
    await wait(10)
    expect(online()).toEqual([ME, OTHER, THIRD])
  })
})

describe('taking over from a moderator who is gone', () => {
  const moderatedBy = (moderator_id: string, more: object = {}) => useRetroStore.setState({ retro: retro({ moderator_id, ...more }) as never })

  it('guard: the longest-joined person online takes over after the grace period', async () => {
    moderatedBy(THIRD)
    await join({ mine: ME, one: OTHER, mod: THIRD })
    push('presence_diff', { joins: {}, leaves: tabs({ mod: THIRD }) })
    await wait(9_000)
    expect(h.claim).not.toHaveBeenCalled()
    await wait(2_000)
    expect(h.claim).toHaveBeenCalledExactlyOnceWith(RETRO, ME)
  })

  it('guard: not while the moderator has another tab, nor by anybody but the successor', async () => {
    moderatedBy(THIRD)
    await join({ mine: ME, mod: THIRD, mod2: THIRD })
    push('presence_diff', { joins: {}, leaves: tabs({ mod: THIRD }) })
    await wait(30_000)
    expect(h.claim).not.toHaveBeenCalled()
  })

  it('guard: closing the only tab tells the server at once', async () => {
    await join({ mine: ME, one: OTHER })
    window.dispatchEvent(new Event('pagehide'))
    expect(h.away).toHaveBeenCalledExactlyOnceWith(`/api/retro/${RETRO}/away`)
  })

  it('closing one of two tabs does not: it would remove the heartbeat of the tab that stays', async () => {
    await join({ mine: ME, second: ME, one: OTHER })
    window.dispatchEvent(new Event('pagehide'))
    expect(h.away).not.toHaveBeenCalled()
  })

  it('also when the role is given to somebody who is not there', async () => {
    await join({ mine: ME, one: OTHER })
    push('postgres_changes', change('retros', 'UPDATE', retro({ moderator_id: THIRD })))
    expect(useRetroStore.getState().retro?.moderator_id).toBe(THIRD)
    await wait(60_000)
    expect(h.claim).toHaveBeenCalledWith(RETRO, ME)
  })

  it('tries again when the request itself fails', async () => {
    moderatedBy(THIRD)
    h.claim.mockResolvedValueOnce({ error: 'TypeError: fetch failed' })
    await join({ mine: ME, one: OTHER })
    await wait(120_000)
    expect(h.claim.mock.calls.length).toBeGreaterThan(1)
  })

  it.each([['a finished', { phase: 'summary' }], ['an archived', { phase: 'discuss', archived_at: '2026-01-02T00:00:00Z' }]])(
    'looking at %s retro does not take its moderator role', async (_name, state) => {
      moderatedBy(THIRD, state)
      await join({ mine: ME })
      await wait(60_000)
      expect(h.claim).not.toHaveBeenCalled()
    })
})

describe('CR-03: what is known about the others', () => {
  const presence = () => usePresenceStore.getState()

  it('connecting, then synchronized once this user is on the list, then reconnecting', async () => {
    await join(null)
    expect(presence().presence).toBe('connecting')
    push('presence_state', tabs({ one: OTHER })) // sent before one's own arrival: may be incomplete
    expect(presence().presence).toBe('connecting')
    push('presence_diff', { joins: tabs({ mine: ME }), leaves: {} })
    expect(presence()).toMatchObject({ presence: 'synced', presentUserIds: [ME, OTHER] })
    act(() => FakeRealtimeSocket.last().drop())
    expect(presence()).toMatchObject({ presence: 'disconnected', presentUserIds: [] })
    await wait(50) // joined again, but no list yet
    expect(FakeRealtimeSocket.sockets).toHaveLength(2)
    expect(presence().presence).toBe('disconnected')
    push('presence_state', tabs({ mine2: ME }))
    expect(presence().presence).toBe('synced')
  })

  it('a grace period that is running when the connection ends starts again afterwards', async () => {
    await join({ mine: ME, one: OTHER })
    push('presence_diff', { joins: {}, leaves: tabs({ one: OTHER }) })
    await wait(4_000)
    act(() => FakeRealtimeSocket.last().drop())
    await wait(3_000)
    expect(online()).toEqual([ME, OTHER]) // last known; shown as unknown
    push('presence_state', tabs({ mine2: ME }))
    await wait(4_900)
    expect(online()).toEqual([ME, OTHER])
    await wait(200)
    expect(online()).toEqual([ME])
  })

  it('somebody in the grace period still counts, but cannot be given the role', async () => {
    await join({ mine: ME, one: OTHER })
    push('presence_diff', { joins: {}, leaves: tabs({ one: OTHER }) })
    expect(online()).toEqual([ME, OTHER])
    expect(presence().presentUserIds).toEqual([ME])
  })

  it('without network nothing is known, and all of it again when it is back', async () => {
    await join({ mine: ME, one: OTHER })
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(presence().presence).toBe('disconnected')
    onLine.mockRestore()
    act(() => void window.dispatchEvent(new Event('online')))
    expect(presence()).toMatchObject({ presence: 'synced', presentUserIds: [ME, OTHER] })
  })

  it('the list of the lost connection does not count after joining again', async () => {
    await join({ mine: ME, one: OTHER })
    act(() => FakeRealtimeSocket.last().drop())
    await wait(50)
    expect(FakeRealtimeSocket.last().tracked(RETRO)).toBe(1) // joined; the new list is on its way
    act(() => void window.dispatchEvent(new Event('online')))
    expect(presence().presence).toBe('disconnected')
  })

  it('a participant who is added while nothing is known is not called online', async () => {
    rest = (table) => (table === 'retro_participants' ? Promise.resolve(participant(THIRD, 2)) : null)
    useRetroStore.setState({ participants: [participant(ME)] as never })
    await join(null)
    push('postgres_changes', change('retro_participants', 'INSERT', { id: `p-${THIRD}`, retro_id: RETRO, user_id: THIRD, online: true }))
    await wait(10)
    expect(useRetroStore.getState().participants).toHaveLength(2)
    expect(online()).toEqual([ME])
  })
})

describe('CR-03: claims that must not happen, or not any more', () => {
  const moderatedBy = (moderator_id: string, more: object = {}) =>
    act(() => useRetroStore.setState({ retro: retro({ moderator_id, ...more }) as never }))
  /** The moderator THIRD has been gone for 9 of the 10 seconds. */
  const almost = async () => {
    moderatedBy(THIRD)
    const hook = await join({ mine: ME, one: OTHER })
    await wait(9_000)
    return hook
  }

  it('guard: without the event, the claim comes', async () => {
    await almost()
    await wait(1_100)
    expect(h.claim).toHaveBeenCalledOnce()
  })
  it.each<[string, () => void]>([
    ['the moderator comes back', () => push('presence_diff', { joins: tabs({ mod: THIRD }), leaves: {} })],
    ['somebody present becomes moderator', () => moderatedBy(OTHER)],
    ['the retro is finished', () => moderatedBy(THIRD, { phase: 'summary' })],
    ['the retro is archived', () => moderatedBy(THIRD, { archived_at: '2026-01-02T00:00:00Z' })],
    ['this user is not on the list any more', () => push('presence_diff', { joins: {}, leaves: tabs({ mine: ME }) })],
  ])('%s', async (_what, happens) => {
    await almost()
    happens()
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('the connection is lost: nobody is absent as long as nothing is known', async () => {
    await almost()
    act(() => FakeRealtimeSocket.last().drop())
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
    push('presence_state', tabs({ mine2: ME, one2: OTHER })) // and then the 10 seconds start again
    await wait(9_900)
    expect(h.claim).not.toHaveBeenCalled()
    await wait(200)
    expect(h.claim).toHaveBeenCalledOnce()
  })
  it('the first list does not name this user yet: it may lack the moderator as well', async () => {
    moderatedBy(THIRD)
    await join({ one: OTHER })
    await wait(60_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('another absent moderator is given 10 seconds of their own', async () => {
    await almost()
    moderatedBy(id(4))
    await wait(9_900)
    expect(h.claim).not.toHaveBeenCalled()
    await wait(200)
    expect(h.claim).toHaveBeenCalledOnce()
  })
  it('somebody else who is there joined earlier', async () => {
    useRetroStore.setState({ participants: [participant(ME, 1), participant(OTHER), participant(THIRD, 2)] as never })
    await almost()
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('guard: ... unless they have left the team and their page is still open', async () => {
    useRetroStore.setState({ participants: [{ ...participant(ME, 1), users: { full_name: 'Me' } }, participant(OTHER), participant(THIRD, 2)] as never })
    moderatedBy(THIRD, { team_id: 't1' })
    await join({ mine: ME, one: OTHER })
    await wait(10_100)
    expect(h.claim).toHaveBeenCalledOnce()
  })
  it('the store holds another retro', async () => {
    await join({ mine: ME })
    moderatedBy(THIRD, { id: RETRO_B })
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('the page was left and the retro opened again: the old page’s knowledge does not count', async () => {
    const hook = await almost()
    hook.unmount()
    act(() => useRetroStore.setState({ retro: retro({ moderator_id: THIRD }) as never, participants: [participant(ME)] as never }))
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('the page is left', async () => {
    const hook = await almost()
    hook.unmount()
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
  it('another retro is opened', async () => {
    const hook = await almost()
    hook.rerender({ retroId: RETRO_B })
    act(() => useRetroStore.setState({ retro: retro({ id: RETRO_B, moderator_id: ME }) as never, participants: [participant(ME)] as never }))
    await wait(50)
    push('presence_state', tabs({ mine: ME }), RETRO_B)
    await wait(120_000)
    expect(h.claim).not.toHaveBeenCalled()
  })
})

describe('CR-03: the heartbeat of a user with several tabs', () => {
  it('leaving the retro in one of two tabs sends no away signal', async () => {
    const hook = await join({ mine: ME, second: ME })
    hook.unmount()
    await wait(10_000)
    expect(h.away).not.toHaveBeenCalled()
  })
  it('guard: leaving it in the only tab does', async () => {
    const hook = await join({ mine: ME })
    hook.unmount()
    await wait(10_000)
    expect(h.away).toHaveBeenCalledOnce()
  })
  it('the tab that stays signs off when it is closed as the last one', async () => {
    await join({ mine: ME, second: ME })
    push('presence_diff', { joins: {}, leaves: tabs({ second: ME }) })
    window.dispatchEvent(new Event('pagehide'))
    expect(h.away).toHaveBeenCalledOnce()
  })
  it.each<[string, () => Promise<unknown>]>([
    ['the list has not arrived yet', () => join(null)],
    ['the list does not name this user yet', () => join({ one: OTHER })],
    ['this tab has lost its connection', async () => {
      await join({ mine: ME, second: ME })
      act(() => FakeRealtimeSocket.last().drop())
    }],
  ])('CR-06: %s: other tabs may be open, so the heartbeat is left to expire', async (_what, state) => {
    await state()
    window.dispatchEvent(new Event('pagehide'))
    expect(h.away).not.toHaveBeenCalled()
  })
  it('CR-06: the tabs counted in one retro say nothing about the next one', async () => {
    const hook = await join({ mine: ME })
    hook.rerender({ retroId: '00000000-0000-4000-8000-0000000000bb' })
    window.dispatchEvent(new Event('pagehide'))
    expect(h.away).not.toHaveBeenCalled()
  })
  it('CR-06: the same when the retro is left within the app', async () => {
    const hook = await join({ mine: ME })
    act(() => FakeRealtimeSocket.last().drop())
    hook.unmount()
    await wait(10_000)
    expect(h.away).not.toHaveBeenCalled()
  })
})

describe('CR-02: late events with the real Realtime client', () => {
  const START = '2026-01-01T10:00:00.000Z'
  const LATER = '2026-01-01T10:20:00.000Z'
  const current = (phase: string, phase_started_at: string) => useRetroStore.setState({ retro: retro({ phase, phase_started_at }) as never })
  const shown = () => useRetroStore.getState().retro
  const event = (phase: string, phase_started_at: string | null) => push('postgres_changes', change('retros', 'UPDATE', retro({ phase, phase_started_at })))

  it('the late event is left out, and the database is asked once, for this row only', async () => {
    current('group', LATER)
    const reads: string[] = []
    rest = (table) => {
      reads.push(table)
      return Promise.resolve(table === 'retros' ? retro({ phase: 'group', phase_started_at: LATER }) : [])
    }
    await join({ mine: ME })
    await wait(100)
    reads.length = 0
    event('write', START)
    expect(shown()?.phase).toBe('group')
    await wait(10)
    expect(shown()?.phase).toBe('group')
    expect(reads).toEqual(['retros'])
  })
  it('a real move that only looks late (the servers’ clocks differ) arrives through that read', async () => {
    current('group', LATER)
    rest = (table) => Promise.resolve(table === 'retros' ? retro({ phase: 'write', phase_started_at: START }) : [])
    await join({ mine: ME })
    await wait(100)
    current('group', LATER)
    event('write', START)
    await wait(10)
    expect(shown()?.phase).toBe('write')
  })
})
