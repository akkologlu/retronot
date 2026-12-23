/** A card that could not be saved: its text is never lost, whichever phase is on screen by then. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WritePhase from '@/components/retro/phases/write-phase'
import { useRetroStore } from '@/lib/store/retro-store'

const OVER = 'The writing phase ended before your card was saved.'
const h = vi.hoisted(() => ({ create: vi.fn(), error: vi.fn(), user: 'u1' }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: h.user } } }) } }) }))
vi.mock('@/app/actions/card', () => ({ createCard: h.create }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/components/retro/phase-timer', () => ({ default: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.error, warning: vi.fn(), success: vi.fn() } }))

const store = () => useRetroStore.getState()
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const columnOf = () => box()!.closest('.rounded-xl')!.querySelector('h3')!.textContent
const phase = (name: string, id = 'r1') => useRetroStore.setState({ retro: { id, phase: name, template_type: 'start-stop-continue', moderator_id: 'u2', created_by: 'u2', config: {} } as never })
function Board() { return useRetroStore((s) => s.retro?.phase) === 'write' ? <WritePhase /> : <p>Another phase</p> }
const go = (name: string) => act(async () => phase(name))
const type = (column: number, text: string) => {
  fireEvent.click(screen.getAllByText('Add Card')[column])
  fireEvent.change(box()!, { target: { value: text } })
}
/** Writes a card and returns how to answer its request. */
const send = async (column: number, text: string) => {
  let answer!: (value: unknown) => void
  h.create.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  type(column, text)
  await act(async () => { fireEvent.keyDown(box()!, { key: 'Enter' }) })
  return (value: unknown) => act(async () => answer(value))
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  h.create.mockReset(); h.error.mockReset(); h.user = 'u1'
  store().reset(); store().beginCardSync('r1'); phase('write')
  await act(async () => { render(<StrictMode><Board /></StrictMode>) })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); store().reset() })

describe('a card that arrives after the writing phase', () => {
  it('is explained, its text can be copied, and it is back in its column when writing resumes', async () => {
    const answer = await send(1, 'Late idea')
    await go('group')
    await answer({ error: OVER, writingOver: true })
    expect(store().cards).toEqual([])
    const [message, options] = h.error.mock.calls[0]
    expect(message).toBe(OVER)
    expect(options).toMatchObject({ description: 'Late idea', duration: Infinity, closeButton: true })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    options.action.onClick()
    expect(writeText).toHaveBeenCalledWith('Late idea')
    await go('write')
    expect(box()?.value).toBe('Late idea')
    expect(columnOf()).toBe('Stop')
    await go('group'); fireEvent.click(document.body); await go('write')
    expect(box()?.value).toBe('Late idea') // still not sent
  })
  it('keeps its text also when this page hears of the next phase only after the refusal', async () => {
    const answer = await send(0, 'Late idea')
    await answer({ error: OVER, writingOver: true })
    expect(box()?.value).toBe('Late idea')
    expect(h.error).toHaveBeenCalledWith(OVER, expect.objectContaining({ description: 'Late idea' }))
    await go('group'); await go('write')
    expect(box()?.value).toBe('Late idea')
  })
  it('several come back one after another', async () => {
    const first = await send(0, 'First'), second = await send(2, 'Second')
    await go('group')
    await first({ error: OVER, writingOver: true }); await second({ error: OVER, writingOver: true })
    await go('write')
    expect(box()?.value).toBe('First')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(box()?.value).toBe('Second')
    expect(columnOf()).toBe('Continue')
  })
  it('shortens a long text in the message only', async () => {
    const long = 'x'.repeat(900), answer = await send(0, long)
    await go('group'); await answer({ error: OVER, writingOver: true })
    expect(h.error.mock.calls[0][1].description.length).toBeLessThan(200)
    await go('write')
    expect(box()?.value).toBe(long)
  })
})

describe('a card refused while writing', () => {
  it('returns to its box', async () => {
    const answer = await send(1, 'Too fast')
    expect(box()).toBeNull()
    await answer({ error: 'Too many cards. Slow down.' })
    expect(box()?.value).toBe('Too fast')
    expect(h.error).toHaveBeenCalledExactlyOnceWith('Too many cards. Slow down.')
  })
  it('does not replace what is being typed by then', async () => {
    const answer = await send(1, 'Too fast')
    type(0, 'Next thought')
    await answer({ error: 'Too many cards. Slow down.' })
    expect(box()?.value).toBe('Next thought')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(box()?.value).toBe('Too fast')
  })
})

it('a saved card leaves nothing behind', async () => {
  const answer = await send(0, 'Fine')
  await answer({ card: store().cards[0] })
  await go('group'); await go('write')
  expect(box()).toBeNull()
})
it('an unsaved text is offered to nobody else and in no other retro', async () => {
  const answer = await send(0, 'Mine')
  await go('group'); await answer({ error: OVER, writingOver: true })
  await act(async () => phase('write', 'r2'))
  expect(box()).toBeNull()
  await go('group'); h.user = 'u9'; await go('write')
  expect(box()).toBeNull()
})
