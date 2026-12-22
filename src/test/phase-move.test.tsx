/**
 * CR-01: what becomes of the phase controls when the request fails, gets no
 * answer or is overtaken. The real controls, hook and store; the test answers
 * for the server action and for the read of the retro.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PhaseControls } from '@/components/retro/phase-controls'
import { PHASE_CHECK_TIMEOUT_MS, PHASE_MOVE_TIMEOUT_MS } from '@/hooks/use-phase-move'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ advance: vi.fn(), back: vi.fn(), toast: vi.fn(), read: vi.fn(), reload: vi.fn(() => true) }))
vi.mock('@/lib/kept-text', () => ({ reloadKeepingText: h.reload }))
vi.mock('@/app/actions/retro', () => ({ advancePhase: h.advance, goToPreviousPhase: h.back }))
vi.mock('sonner', () => ({ toast: { error: h.toast } }))
vi.mock('@/lib/supabase/client', () => {
  const query = { select: () => query, eq: (_: string, id: string) => { query.id = id; return query }, abortSignal: () => query, single: () => h.read(query.id), id: '' }
  return { createClient: () => ({ from: () => query }) }
})

const [RETRO, OTHER_RETRO] = ['retro-a', 'retro-b']
const START = '2026-01-01T10:00:00.000Z'
const LATER = '2026-01-01T10:20:00.000Z'
const row = (phase = 'write', more: object = {}) => ({ id: RETRO, phase, phase_started_at: START, config: {}, created_by: 'm', moderator_id: 'm', ...more })
const MOVED = row('group', { phase_started_at: LATER })
const NEVER = new Promise(() => {})
const store = () => useRetroStore.getState()

/** The controls as the board shows them: always for the retro in the store. */
function Board() {
  const retro = useRetroStore((s) => s.retro)
  return retro ? <PhaseControls retro={retro} isModerator /> : null
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const confirm = async () => {
  if (!screen.queryByText('Continue')) fireEvent.click(screen.getByText('Next Phase'))
  await act(async () => { fireEvent.click(screen.getByText('Continue')) })
}
const leave = () => screen.getByText(/^(Cancel|Close)$/) as HTMLButtonElement // see CR-11
const locked = () => leave().disabled

beforeEach(() => {
  vi.useFakeTimers()
  for (const f of Object.values(h)) f.mockReset()
  h.read.mockResolvedValue({ data: row(), error: null })
  store().setRetro(row() as never)
  render(<Board />)
})
afterEach(() => { cleanup(); vi.useRealTimers(); store().reset() })

describe('a request that fails', () => {
  it.each([
    ['is rejected', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['throws', () => { throw new Error('no such action') }],
    ['is refused', async () => ({ error: 'Not authorized' })],
  ])('%s: the retro is read, the controls are free again, nothing is repeated', async (_name, answer) => {
    h.advance.mockImplementation(answer)
    await confirm()
    await wait(0)
    expect(locked()).toBe(false)
    expect(h.read).toHaveBeenCalledTimes(1)
    expect(h.toast).toHaveBeenCalledTimes(1)
    await wait(300_000)
    expect(h.advance).toHaveBeenCalledTimes(1)
  })

  it('names the reason the server gave', async () => {
    h.advance.mockResolvedValue({ error: 'Not authorized' })
    await confirm()
    expect(h.toast).toHaveBeenCalledWith('Not authorized')
  })

  it('that had worked nevertheless shows the new phase and no error', async () => {
    h.advance.mockRejectedValue(new TypeError('Failed to fetch'))
    h.read.mockResolvedValue({ data: MOVED, error: null })
    await confirm()
    expect(store().retro?.phase).toBe('group')
    expect(h.toast).not.toHaveBeenCalled()
  })
})

describe('a request that is never answered', () => {
  let fail: () => void
  beforeEach(() => { h.advance.mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')) })) })

  it('keeps the controls locked for 30 seconds and not longer', async () => {
    expect(PHASE_MOVE_TIMEOUT_MS).toBe(30_000)
    await confirm()
    await wait(PHASE_MOVE_TIMEOUT_MS - 1)
    expect(locked()).toBe(true)
    await wait(1)
    expect(locked()).toBe(false)
    expect(h.toast).toHaveBeenCalledTimes(1)
    await wait(300_000)
    expect(h.advance).toHaveBeenCalledTimes(1)
  })

  it('frees the controls also when the retro cannot be read', async () => {
    h.read.mockReturnValue(NEVER)
    await confirm()
    await wait(PHASE_MOVE_TIMEOUT_MS + PHASE_CHECK_TIMEOUT_MS - 1)
    expect(locked()).toBe(true)
    await wait(1)
    expect(locked()).toBe(false)
    expect(h.toast).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/confirm/))
  })

  describe('and the outcome is not known: the next attempt', () => {
    beforeEach(async () => {
      h.read.mockResolvedValue({ data: null, error: { message: 'offline' } })
      await confirm()
      await wait(PHASE_MOVE_TIMEOUT_MS)
      expect(h.toast).toHaveBeenCalledTimes(1)
    })

    it('sends no move while the retro cannot be read', async () => {
      await confirm()
      expect(h.advance).toHaveBeenCalledTimes(1)
      expect(locked()).toBe(false)
      expect(h.toast).toHaveBeenCalledTimes(2)
    })
    it('sends no move when the first one had worked, and shows the new phase', async () => {
      h.read.mockResolvedValue({ data: MOVED, error: null })
      await confirm()
      expect(h.advance).toHaveBeenCalledTimes(1)
      expect(store().retro?.phase).toBe('group')
    })
    it('sends no move when the retro came back to the same phase meanwhile', async () => {
      h.read.mockResolvedValue({ data: row('write', { phase_started_at: LATER }), error: null })
      await confirm()
      expect(h.advance).toHaveBeenCalledTimes(1)
      expect(store().retro?.phase_started_at).toBe(LATER)
    })
    it('sends the move once it is certain that the retro is still there', async () => {
      await act(async () => fail()) // the first request has ended, see CR-05 below
      h.read.mockResolvedValue({ data: row(), error: null })
      await confirm()
      expect(h.advance).toHaveBeenCalledTimes(2)
    })
  })
})

// Next.js sends server actions one after another: whatever follows a request
// without an answer waits in the browser, and goes out whenever that one ends.
describe('CR-05: a request that still has no answer blocks the next one', () => {
  let end: (value: unknown) => void
  const reload = () => screen.queryByText('Reload page')
  beforeEach(async () => {
    h.advance.mockImplementation(() => new Promise((resolve) => { end = resolve }))
    await confirm()
    await wait(PHASE_MOVE_TIMEOUT_MS)
  })

  it('a second attempt is not put behind it: it could move the retro long after it was cancelled', async () => {
    await confirm()
    await wait(0)
    expect(locked()).toBe(false)
    expect(h.advance).toHaveBeenCalledTimes(1)
    fireEvent.click(leave())
    await act(async () => end({ error: 'late' }))
    await wait(300_000)
    expect(h.advance).toHaveBeenCalledTimes(1)
  })
  it('a reload is offered, and only done on request', async () => {
    expect(reload()).not.toBeNull()
    await wait(300_000)
    expect(h.reload).not.toHaveBeenCalled()
    fireEvent.click(reload()!)
    expect(h.reload).toHaveBeenCalledOnce()
    expect(h.advance).toHaveBeenCalledTimes(1)
  })
  it('the retro is read before every attempt, and a move that worked after all is shown', async () => {
    h.read.mockClear()
    h.read.mockResolvedValue({ data: MOVED, error: null })
    await confirm()
    expect(h.read).toHaveBeenCalledTimes(1)
    expect(h.advance).toHaveBeenCalledTimes(1)
    expect(store().retro?.phase).toBe('group')
  })
  it('once the first request has ended, the next attempt reads the retro and is sent', async () => {
    h.read.mockClear()
    await act(async () => end({ error: 'late' }))
    expect(reload()).toBeNull()
    await confirm()
    expect(h.read).toHaveBeenCalledTimes(1)
    expect(h.advance).toHaveBeenCalledTimes(2)
  })
  it('it also blocks the next phase, when the retro got there without the answer', async () => {
    act(() => void store().applyServerRetro(MOVED as never))
    h.read.mockResolvedValue({ data: MOVED, error: null })
    await confirm()
    await wait(0)
    expect(h.advance).toHaveBeenCalledTimes(1)
    expect(reload()).not.toBeNull()
  })
})

it('CR-05: a move right after another one waits for the answer to the first', async () => {
  let answer: (value: unknown) => void = () => {}
  h.advance.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  await confirm()
  act(() => void store().applyServerRetro(MOVED as never)) // realtime was faster than the answer
  h.read.mockResolvedValue({ data: MOVED, error: null })
  await confirm()
  expect(h.advance).toHaveBeenCalledTimes(1)
  expect(locked()).toBe(true)
  await act(async () => answer({ success: true, nextPhase: 'group' }))
  expect(h.advance).toHaveBeenCalledTimes(2)
  expect(h.advance).toHaveBeenLastCalledWith(RETRO, 'group', LATER)
})

describe('CR-11: Cancel only for what was not sent, Close for what cannot be called back', () => {
  const open = () => fireEvent.click(screen.getByText('Next Phase'))
  const warning = () => screen.queryByText(/Closing this dialog does not cancel it.*may still take effect/)
  const says = (word: string) => expect([leave().textContent, warning() !== null]).toEqual([word, word === 'Close'])

  it('a confirmation that was not sent: Cancel, and nothing is ever sent', async () => {
    open()
    says('Cancel')
    fireEvent.click(leave())
    await wait(300_000)
    expect(h.advance).not.toHaveBeenCalled()
  })
  it('the word is Close from the moment of sending', async () => {
    h.advance.mockReturnValue(NEVER)
    await confirm()
    expect(leave().textContent).toBe('Close')
    expect(locked()).toBe(true)
  })
  it('no answer in time (the move may wait behind another action): Close, and it says what that means', async () => {
    h.advance.mockReturnValue(NEVER)
    await confirm()
    await wait(PHASE_MOVE_TIMEOUT_MS)
    says('Close')
    fireEvent.click(leave())
    expect(screen.queryByText('Continue')).toBeNull()
    open() // still true for the request that is out
    says('Close')
  })
  it.each<[string, () => unknown, object | null]>([
    ['the connection failed, the retro is unchanged so far', () => Promise.reject(new TypeError('Failed to fetch')), row()],
    ['the connection failed, the retro cannot be read', () => Promise.reject(new TypeError('Failed to fetch')), null],
    ['the server answered, the retro cannot be read', async () => ({ error: 'The change could not be confirmed.' }), null],
  ])('%s: Close', async (_what, answer, data) => {
    h.advance.mockImplementation(answer)
    h.read.mockResolvedValue({ data, error: data ? null : { message: 'offline' } })
    await confirm()
    says('Close')
    expect(h.toast).not.toHaveBeenCalledWith(expect.stringMatching(/did not change/))
  })
  it('the server refused and the retro was read: nothing is out any more, so Cancel', async () => {
    h.advance.mockResolvedValue({ error: 'Not authorized' })
    await confirm()
    says('Cancel')
  })
  it('a later attempt with a clear answer settles it', async () => {
    h.advance.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ error: 'Not authorized' })
    await confirm()
    says('Close')
    await confirm()
    says('Cancel')
  })
  it('the next visit starts with Cancel', async () => {
    h.advance.mockRejectedValue(new TypeError('Failed to fetch'))
    await confirm()
    act(() => void store().applyServerRetro(row('write', { phase_started_at: LATER }) as never))
    open()
    says('Cancel')
  })
  it('it is still known after the controls were rendered anew', async () => {
    h.advance.mockRejectedValue(new TypeError('Failed to fetch'))
    await confirm()
    cleanup()
    render(<Board />)
    open()
    says('Close')
  })
})

describe('CR-07: a confirmation belongs to one visit', () => {
  const open = () => fireEvent.click(screen.getByText('Next Phase'))

  it.each<[string, object]>([
    ['another tab went to grouping and back, and only the return arrived', row('write', { phase_started_at: LATER })],
    ['another retro in the same phase is shown', row('write', { id: OTHER_RETRO })],
  ])('%s: it is gone and moves nothing', async (_what, next) => {
    open()
    expect(screen.queryByText('Continue')).not.toBeNull()
    act(() => void store().applyServerRetro(next as never))
    await wait(500)
    expect(screen.queryByText('Continue')).toBeNull()
    expect(h.advance).not.toHaveBeenCalled()
  })
  it('the lock of a move ends with its visit, not only with its phase', async () => {
    h.advance.mockReturnValue(NEVER)
    await confirm()
    expect(locked()).toBe(true)
    act(() => void store().applyServerRetro(row('write', { phase_started_at: LATER }) as never))
    open()
    expect(locked()).toBe(false)
  })
  it('the lock does not come back with its retro, when the move ended while another one was shown', async () => {
    let answer: (value: unknown) => void = () => {}
    h.advance.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await confirm()
    act(() => store().setRetro(row('write', { id: OTHER_RETRO }) as never))
    await act(async () => answer({ error: 'late' }))
    act(() => store().setRetro(row() as never))
    open()
    expect(locked()).toBe(false)
  })
  it('the row that was read decides, even when an event of the old visit keeps it off the screen', async () => {
    let read: (value: unknown) => void = () => {}
    h.advance.mockRejectedValue(new TypeError('Failed to fetch'))
    h.read.mockImplementation(() => new Promise((resolve) => { read = resolve }))
    await confirm()
    act(() => void store().applyServerRetro(row('write', { config: { phaseTimers: { write: 9 } } }) as never))
    await act(async () => read({ data: row('write', { phase_started_at: LATER }), error: null }))
    expect(h.toast).not.toHaveBeenCalled() // "The phase did not change" would be wrong
  })
  it('the message about a move of an earlier visit does not appear in the new one', async () => {
    h.read.mockResolvedValue({ data: null, error: { message: 'offline' } })
    let answer: (value: unknown) => void = () => {}
    h.advance.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await confirm()
    act(() => void store().applyServerRetro(row('write', { phase_started_at: LATER }) as never))
    await act(async () => answer({ error: 'late' }))
    expect(h.toast).not.toHaveBeenCalled()
  })
  it('guard: a timer or moderator change of the same visit leaves it open', () => {
    open()
    act(() => void store().applyServerRetro(row('write', { phase_started_at: START.replace('.000Z', '+00:00'), config: { phaseTimers: { write: 9 } } }) as never))
    expect(screen.queryByText('Continue')).not.toBeNull()
  })
})

describe('answers that come too late', () => {
  let answer: (value: unknown) => void
  beforeEach(() => { h.advance.mockImplementation(() => new Promise((resolve) => { answer = resolve })) })

  it('after the timeout: no second message', async () => {
    await confirm()
    await wait(PHASE_MOVE_TIMEOUT_MS)
    await act(async () => answer({ error: 'late' }))
    expect(h.toast).toHaveBeenCalledTimes(1)
  })

  it('after a switch to another retro: neither its controls nor its data are touched', async () => {
    await confirm()
    const other = row('write', { id: OTHER_RETRO })
    act(() => store().setRetro(other as never))
    fireEvent.click(screen.getByText('Next Phase'))
    expect(locked()).toBe(false)
    h.read.mockResolvedValue({ data: MOVED, error: null })
    await act(async () => answer({ error: 'late' }))
    await wait(PHASE_MOVE_TIMEOUT_MS)
    expect(h.toast).not.toHaveBeenCalled()
    expect(store().retro).toEqual(other)
  })

  it('a read of the retro that was left does not reach the next one', async () => {
    let read: (value: unknown) => void = () => {}
    h.read.mockImplementation(() => new Promise((resolve) => { read = resolve }))
    await confirm()
    await act(async () => answer({ error: 'no' }))
    const other = row('vote', { id: OTHER_RETRO })
    act(() => store().setRetro(other as never))
    await act(async () => read({ data: MOVED, error: null }))
    expect(store().retro).toEqual(other)
    expect(h.toast).not.toHaveBeenCalled()
  })

  it('of an earlier move does not free the controls of a newer one', async () => {
    await confirm()
    const first = answer
    act(() => void store().applyServerRetro(MOVED as never)) // realtime was faster
    await confirm()
    expect(locked()).toBe(true)
    await act(async () => first({ success: true, nextPhase: 'group' }))
    expect(locked()).toBe(true)
    expect(h.toast).not.toHaveBeenCalled()
  })

  it('after the page was left: nothing happens', async () => {
    await confirm()
    cleanup()
    await act(async () => answer({ error: 'late' }))
    expect(h.toast).not.toHaveBeenCalled()
  })
})

it('names the visit on screen, forward and back', async () => {
  h.advance.mockResolvedValue({ error: 'no' })
  h.back.mockResolvedValue({ error: 'no' })
  h.read.mockResolvedValue({ data: row('group'), error: null })
  act(() => store().setRetro(row('group') as never))
  await confirm()
  expect(h.advance).toHaveBeenCalledExactlyOnceWith(RETRO, 'group', START)
  fireEvent.click(screen.getByText('Cancel'))
  await wait(500)
  fireEvent.click(screen.getByText('Back'))
  await act(async () => { fireEvent.click(screen.getByText('Go back')) })
  expect(h.back).toHaveBeenCalledExactlyOnceWith(RETRO, 'group', START)
})

it('a move the server confirmed is no error when the retro cannot be read', async () => {
  h.advance.mockResolvedValue({ success: true, nextPhase: 'group' })
  h.read.mockResolvedValue({ data: null, error: { message: 'offline' } })
  await confirm()
  expect(h.toast).not.toHaveBeenCalled()
  expect(locked()).toBe(false)
})
