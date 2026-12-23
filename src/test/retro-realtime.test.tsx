/**
 * useRetroRealtime against the installed supabase-js and realtime-js, with a
 * fake WebSocket that plays the Realtime server. Covers what the app relies on:
 * postgres_changes, presence, broadcast, reconnect and channel cleanup.
 *
 * The hook under test is the real one; only its dependencies are replaced. Its
 * safety poll cannot mask a missed event: it first runs after 5 seconds and
 * every REST request in this suite stays pending, so every store change below
 * comes from the socket.
 */
import { createBrowserClient } from '@supabase/ssr'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetroRealtime } from '@/hooks/use-retro-realtime'
import { useRetroStore } from '@/lib/store/retro-store'
import { TYPING_EXPIRES_MS } from '@/lib/typing-signal'

const RETRO_ID = '00000000-0000-4000-8000-0000000000aa'
const TOPIC = `realtime:retro:${RETRO_ID}`
const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

type Frame = { joinRef: string | null; ref: string | null; topic: string; event: string; payload: Record<string, unknown> }

/** Plays the Realtime server for every socket the client opens. */
class FakeRealtimeSocket {
  static sockets: FakeRealtimeSocket[] = []
  readyState = 0
  binaryType = 'arraybuffer'
  frames: Frame[] = []
  binaryFrames: ArrayBuffer[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(public url: string) {
    FakeRealtimeSocket.sockets.push(this)
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }

  send(data: string | ArrayBuffer | Uint8Array) {
    if (typeof data !== 'string') {
      this.binaryFrames.push(data instanceof Uint8Array ? data.slice().buffer : data)
      return
    }
    const [joinRef, ref, topic, event, payload] = JSON.parse(data)
    this.frames.push({ joinRef, ref, topic, event, payload })
    if (event === 'phx_join') {
      // The server answers with an id for every postgres_changes filter, in order.
      const filters = (payload.config?.postgres_changes ?? []) as Record<string, unknown>[]
      const response = { postgres_changes: filters.map((f, i) => ({ ...f, id: 100 + i })) }
      this.reply(joinRef, ref, topic, { status: 'ok', response })
    } else if (ref) {
      this.reply(joinRef, ref, topic, { status: 'ok', response: {} })
    }
  }

  close() {
    this.drop(1000)
  }

  /** Ends the connection the way a network failure does. */
  drop(code = 1006) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code, reason: '', wasClean: code === 1000 })
  }

  push(event: string, payload: unknown, topic = TOPIC) {
    this.onmessage?.({ data: JSON.stringify([null, null, topic, event, payload]) })
  }

  framesFor(event: string) {
    return this.frames.filter((f) => f.topic === TOPIC && f.event === event)
  }

  private reply(joinRef: string | null, ref: string, topic: string, payload: unknown) {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', payload]) }))
  }
}

const client = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => client.current }))
vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: vi.fn() }))
vi.mock('@/lib/heartbeat', () => ({ HEARTBEAT_MS: 60_000, sendHeartbeat: () => () => {} }))

const socket = (i = -1) => FakeRealtimeSocket.sockets.at(i)!
const participant = (userId: string, id: string) => ({
  id,
  retro_id: RETRO_ID,
  user_id: userId,
  joined_at: '2026-01-01T00:00:00Z',
  online: false,
})
const columns = (row: Record<string, unknown>) => Object.keys(row).map((name) => ({ name, type: 'text' }))
const AT = '2026-01-01T00:00:00Z'
/** A postgres_changes message for the binding the server numbered `id` (100 + its position). */
const change = (id: number, table: string, type: string, record?: Record<string, unknown>, old?: Record<string, unknown>) => ({
  ids: [id],
  data: { type, schema: 'public', table, commit_timestamp: AT, columns: columns(record ?? old ?? {}), record, old_record: old },
})
const CARD = { id: 'c1', retro_id: RETRO_ID, column_name: 'Start', content: 'Çalışma güzeldi', group_id: null }

beforeEach(() => {
  FakeRealtimeSocket.sockets = []
  // REST requests (the safety poll) stay pending; this suite is about the socket.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  client.current = createBrowserClient('http://127.0.0.1:54321', 'synthetic-anon-key', {
    isSingleton: false,
    realtime: { transport: FakeRealtimeSocket as never, reconnectAfterMs: () => 10 },
  })
  useRetroStore.setState({
    retro: { id: RETRO_ID, created_by: ME, moderator_id: ME, phase: 'group' } as never,
    participants: [participant(ME, 'p1'), participant(OTHER, 'p2')] as never,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useRetroStore.getState().reset()
})

async function subscribe() {
  const hook = renderHook(() => useRetroRealtime(RETRO_ID, ME))
  await vi.waitFor(() => expect(socket().framesFor('presence')).toHaveLength(1))
  return hook
}

describe('useRetroRealtime with the installed Realtime client', () => {
  it('joins with the app filters, then tracks presence once subscribed', async () => {
    const hook = await subscribe()

    const [join] = socket().framesFor('phx_join')
    const config = join.payload.config as { postgres_changes: Record<string, string>[] }
    expect(config.postgres_changes).toEqual([
      { event: '*', schema: 'public', table: 'retro_cards', filter: `retro_id=eq.${RETRO_ID}` },
      { event: '*', schema: 'public', table: 'retro_participants', filter: `retro_id=eq.${RETRO_ID}` },
      { event: '*', schema: 'public', table: 'retro_groups', filter: `retro_id=eq.${RETRO_ID}` },
      { event: '*', schema: 'public', table: 'retro_votes', filter: `retro_id=eq.${RETRO_ID}` },
      { event: 'UPDATE', schema: 'public', table: 'retros', filter: `id=eq.${RETRO_ID}` },
      { event: '*', schema: 'public', table: 'action_items', filter: `retro_id=eq.${RETRO_ID}` },
    ])
    expect(socket().framesFor('presence')[0].payload).toEqual({
      type: 'presence',
      event: 'track',
      payload: { user_id: ME, draft: null },
    })
    hook.unmount()
  })

  it('applies card inserts, updates and deletes', async () => {
    const hook = await subscribe()

    act(() => socket().push('postgres_changes', change(100, 'retro_cards', 'INSERT', CARD)))
    expect(useRetroStore.getState().cards).toEqual([CARD])

    const edited = { ...CARD, content: 'Düzenlendi' }
    act(() => socket().push('postgres_changes', change(100, 'retro_cards', 'UPDATE', edited, { id: 'c1' })))
    expect(useRetroStore.getState().cards).toEqual([edited])

    act(() => socket().push('postgres_changes', change(100, 'retro_cards', 'DELETE', undefined, { id: 'c1' })))
    expect(useRetroStore.getState().cards).toEqual([])
    hook.unmount()
  })

  it('applies postgres_changes inserts, updates and deletes to the store', async () => {
    const hook = await subscribe()
    const card = { id: 'c1', retro_id: RETRO_ID, column_name: 'Start', content: 'Çalışma güzeldi' }
    const vote = { id: 'v1', retro_id: RETRO_ID, card_id: 'c1', user_id: OTHER }
    useRetroStore.setState({ votes: [vote] as never })

    act(() => {
      const at = '2026-01-01T00:00:00Z'
      socket().push('postgres_changes', {
        ids: [100],
        data: { type: 'INSERT', schema: 'public', table: 'retro_cards', commit_timestamp: at, columns: columns(card), record: card },
      })
      socket().push('postgres_changes', {
        ids: [104],
        data: {
          type: 'UPDATE', schema: 'public', table: 'retros', commit_timestamp: at,
          columns: columns({ id: '', phase: '' }), record: { id: RETRO_ID, phase: 'vote' }, old_record: { id: RETRO_ID },
        },
      })
      socket().push('postgres_changes', {
        ids: [103],
        data: { type: 'DELETE', schema: 'public', table: 'retro_votes', commit_timestamp: at, columns: columns(vote), old_record: { id: 'v1' } },
      })
    })

    const state = useRetroStore.getState()
    expect(state.cards).toEqual([card])
    expect(state.retro?.phase).toBe('vote')
    expect(state.votes).toEqual([])
    hook.unmount()
  })

  it('tracks who is online from presence sync, joins and leaves', async () => {
    const hook = await subscribe()
    const online = () =>
      Object.fromEntries(useRetroStore.getState().participants.map((p) => [p.user_id, p.online]))

    act(() => socket().push('presence_state', { a: { metas: [{ phx_ref: 'r1', user_id: ME, draft: null }] } }))
    expect(online()).toEqual({ [ME]: true, [OTHER]: false })

    act(() =>
      socket().push('presence_diff', {
        joins: { b: { metas: [{ phx_ref: 'r2', user_id: OTHER, draft: { column: 'Start', length: 4 } }] } },
        leaves: {},
      })
    )
    expect(online()).toEqual({ [ME]: true, [OTHER]: true })
    expect(useRetroStore.getState().drafts[OTHER]).toEqual({ column: 'Start', length: 4 })

    act(() =>
      socket().push('presence_diff', {
        joins: {},
        leaves: { b: { metas: [{ phx_ref: 'r2', user_id: OTHER, draft: null }] } },
      })
    )
    // Going offline is debounced; the draft goes at once.
    expect(useRetroStore.getState().drafts[OTHER]).toBeUndefined()
    expect(Object.keys(useRetroStore.getState().realtimeChannel!.presenceState())).toEqual(['a'])
    hook.unmount()
  })

  it('ends a typing indicator when the card arrives, or by itself when no signal follows', async () => {
    const hook = await subscribe()
    const typing = (length: number) =>
      act(() => socket().push('broadcast', { type: 'broadcast', event: 'typing', payload: { user_id: OTHER, draft: { column: 'Stop', length } } }))
    const draft = () => useRetroStore.getState().drafts[OTHER]

    typing(2)
    act(() =>
      socket().push('broadcast', {
        type: 'broadcast',
        event: 'card_sync',
        payload: { action: 'insert', card: { ...CARD, id: 'c9', content: '', author_id: OTHER } },
      })
    )
    expect(draft()).toBeUndefined()

    vi.useFakeTimers()
    try {
      typing(2)
      act(() => void vi.advanceTimersByTime(TYPING_EXPIRES_MS - 1_000))
      typing(30) // still typing: the time starts again
      act(() => void vi.advanceTimersByTime(TYPING_EXPIRES_MS - 1_000))
      expect(draft()).toEqual({ column: 'Stop', length: 30 })
      act(() => void vi.advanceTimersByTime(1_000))
      expect(draft()).toBeUndefined()
    } finally {
      vi.useRealTimers()
      hook.unmount()
    }
  })

  it('receives broadcasts and sends them as binary user broadcast frames', async () => {
    const hook = await subscribe()

    act(() =>
      socket().push('broadcast', {
        type: 'broadcast',
        event: 'typing',
        payload: { user_id: OTHER, draft: { column: 'Stop', length: 2 } },
      })
    )
    expect(useRetroStore.getState().drafts[OTHER]).toEqual({ column: 'Stop', length: 2 })

    await useRetroStore.getState().realtimeChannel!.send({
      type: 'broadcast',
      event: 'discussion_card',
      payload: { card_id: 'c1' },
    })
    const sent = new TextDecoder().decode(socket().binaryFrames.at(-1))
    expect(sent).toContain(TOPIC)
    expect(sent).toContain('discussion_card')
    expect(sent).toContain('{"card_id":"c1"}')
    hook.unmount()
  })

  it('rejoins and tracks presence again after the connection drops', async () => {
    const hook = await subscribe()
    const first = socket()

    act(() => first.drop())

    await vi.waitFor(() => expect(FakeRealtimeSocket.sockets).toHaveLength(2))
    await vi.waitFor(() => expect(socket().framesFor('presence')).toHaveLength(1))
    expect(socket().framesFor('phx_join')).toHaveLength(1)
    expect(useRetroStore.getState().realtimeChannel?.state).toBe('joined')

    // Events on the new connection still reach the hook.
    act(() => socket().push('postgres_changes', change(104, 'retros', 'UPDATE', { id: RETRO_ID, phase: 'discuss' }, { id: RETRO_ID })))
    expect(useRetroStore.getState().retro?.phase).toBe('discuss')
    hook.unmount()
  })

  it('leaves the channel and clears the store on unmount', async () => {
    const hook = await subscribe()
    const supabase = client.current as ReturnType<typeof createBrowserClient>
    expect(supabase.getChannels()).toHaveLength(1)

    hook.unmount()

    await vi.waitFor(() => expect(socket(0).framesFor('phx_leave')).toHaveLength(1))
    expect(supabase.getChannels()).toEqual([])
    expect(useRetroStore.getState().realtimeChannel).toBeNull()

    // A late message for the old channel no longer changes the store.
    act(() => socket(0).push('postgres_changes', change(100, 'retro_cards', 'INSERT', CARD)))
    expect(useRetroStore.getState().cards).toEqual([])
  })
})
