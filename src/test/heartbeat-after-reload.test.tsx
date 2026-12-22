/**
 * The heartbeat around a page load. Opening or reloading a retro sends the old
 * page's away signal through the app's server, while the new page's first beat
 * goes straight to the database. The away signal can therefore land second and
 * delete the new beat; the server then takes a present moderator for gone.
 */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetroRealtime } from '@/hooks/use-retro-realtime'
import { useRetroStore } from '@/lib/store/retro-store'

const RETRO_ID = '00000000-0000-4000-8000-0000000000aa'
const ME = '00000000-0000-4000-8000-000000000001'

/** What retro_presence holds for this user, as touch_participant and mark_participant_away leave it. */
const server = vi.hoisted(() => ({ heartbeat: false, beats: 0, listed: {} as object, connect: null as null | (() => void) }))

vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: vi.fn() }))
vi.mock('@/lib/supabase/client', () => {
  const unanswered: object = new Proxy({}, {
    get: (_, key) => (key === 'then' ? () => {} : () => unanswered),
  })
  const channel: Record<string, unknown> = { presenceState: () => server.listed, track: async () => 'ok', send: async () => 'ok' }
  let sync = () => {}
  channel.on = (type: string, filter: { event: string }, callback: () => void) => {
    if (type === 'presence' && filter.event === 'sync') sync = callback
    return channel
  }
  channel.subscribe = (callback: (status: string) => void) => {
    server.connect = () => { callback('SUBSCRIBED'); sync() }
    return channel
  }
  return {
    createClient: () => ({
      from: () => unanswered,
      channel: () => channel,
      removeChannel: async () => 'ok',
      rpc: async (name: string) => {
        if (name === 'touch_participant') {
          server.heartbeat = true
          server.beats++
        }
        return { error: null }
      },
    }),
  }
})

const awayArrives = () => { server.heartbeat = false }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  server.heartbeat = false
  server.beats = 0
  server.listed = {}
  Object.defineProperty(navigator, 'sendBeacon', {
    value: vi.fn(() => { awayArrives(); return true }),
    configurable: true,
  })
  useRetroStore.setState({ retro: { id: RETRO_ID, created_by: ME, moderator_id: ME, phase: 'vote' } as never })
})

afterEach(() => {
  vi.useRealTimers()
  useRetroStore.getState().reset()
})

describe('heartbeat after a page load', () => {
  it.each([200, 1_000, 3_000, 5_000])('is back soon when the old page is signed off %i ms late', async (late) => {
    const hook = renderHook(() => useRetroRealtime(RETRO_ID, ME))
    await pass(late)
    awayArrives()

    await pass(6_000)
    expect(server.heartbeat).toBe(true)
    hook.unmount()
  })

  it('stays gone once the user has left the retro', async () => {
    const hook = renderHook(() => useRetroRealtime(RETRO_ID, ME))
    await pass(500)
    server.listed = { tab: [{ user_id: ME }] } // presence knows this tab, and no other
    server.connect!()
    hook.unmount()
    await pass(60_000)
    expect(server.heartbeat).toBe(false)
  })

  it('adds only two beats to the regular ones', async () => {
    const hook = renderHook(() => useRetroRealtime(RETRO_ID, ME))
    await pass(60_000)
    expect(server.beats).toBe(1 + 2 + 3)
    hook.unmount()
  })
})
