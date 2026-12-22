import { describe, expect, it, vi } from 'vitest'
import { createTypingSignal, TYPING_EXPIRES_MS, TYPING_REFRESH_MS } from '@/lib/typing-signal'

function writer(state = 'joined') {
  const clock = { now: 0 }
  const channel = { state, send: vi.fn<(msg: { payload: { draft: unknown } }) => Promise<string>>(async () => 'ok') }
  const signal = createTypingSignal(() => channel as never, () => clock.now)
  const drafts = () => channel.send.mock.calls.map(([m]) => m.payload.draft)
  /** One key every `gap` ms. */
  const type = (keys: number, gap = 200, column = 'Start') => {
    for (let i = 1; i <= keys; i++) {
      signal.typed('u1', column, i)
      clock.now += gap
    }
  }
  return { clock, channel, signal, drafts, type }
}

describe('typing signal', () => {
  it('announces the first key at once and then repeats at most every refresh interval', () => {
    const w = writer()
    w.type(1)
    expect(w.drafts()).toEqual([{ column: 'Start', length: 1 }])
    w.type(100) // 20 more seconds of typing
    expect(w.drafts()).toHaveLength(1 + Math.floor(20_000 / TYPING_REFRESH_MS))
  })

  it('refreshes before the receivers let the indicator expire', () => {
    expect(TYPING_EXPIRES_MS).toBeGreaterThan(TYPING_REFRESH_MS + 2_000)
  })

  it('announces a new column and the next card at once', () => {
    const w = writer()
    w.type(3)
    w.type(3, 200, 'Stop')
    w.signal.submitted()
    w.type(3, 200, 'Stop')
    expect(w.drafts()).toEqual([{ column: 'Start', length: 1 }, { column: 'Stop', length: 1 }, { column: 'Stop', length: 1 }])
  })

  it('ends once, also when the text is deleted', () => {
    const w = writer()
    w.signal.stop('u1')
    w.type(2)
    w.signal.typed('u1', 'Start', 0)
    w.signal.stop('u1')
    expect(w.drafts()).toEqual([{ column: 'Start', length: 1 }, null])
  })

  it('sends nothing while disconnected and announces the next key after the connection is back', () => {
    const w = writer('joining')
    w.type(5)
    expect(w.channel.send).not.toHaveBeenCalled()
    w.channel.state = 'joined'
    w.type(1)
    expect(w.drafts()).toHaveLength(1)
  })
})
