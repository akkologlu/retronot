/** CR-05: text that was not sent survives the reload the user asks for, and is not kept for anything else. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import WritePhase from '@/components/retro/phases/write-phase'
import { reloadKeepingText } from '@/lib/kept-text'
import { useRetroStore } from '@/lib/store/retro-store'

const ME = 'u1'
const h = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } }) }))
vi.mock('@/app/actions/card', () => ({ createCard: h.create, updateCardContent: () => new Promise(() => {}) }))
vi.mock('@/app/actions/retro', () => ({ setDiscussionCard: async () => ({ success: true }) }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/lib/ai', () => ({ draftActionItem: vi.fn() }))

const card = (id: string, content: string, author_id = ME) => ({ id, retro_id: 'r1', column_name: 'Stop', content, author_id, group_id: null, author_revealed: false, participant_id: null, created_at: '2026-01-01T00:00:00Z' })
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const action = () => screen.getByPlaceholderText('Add an action item...') as HTMLInputElement
const reload = vi.fn()

/** The page as it opens: the store is filled by the server, then the phase is shown. */
async function open(Phase: () => React.ReactNode, more: { cards?: object[]; id?: string } = {}) {
  cleanup()
  const phase = Phase === WritePhase ? 'write' : 'discuss'
  useRetroStore.getState().reset()
  useRetroStore.getState().beginCardSync('r1')
  useRetroStore.setState({
    retro: { id: more.id ?? 'r1', phase, template_type: 'start-stop-continue', moderator_id: ME, created_by: ME, config: {}, current_discussion_card_id: 'c1' } as never,
    cards: (more.cards ?? [card('c1', 'Saved')]) as never,
  })
  await act(async () => { render(<StrictMode><Phase /></StrictMode>) })
}
const write = (column: number, text: string) => {
  fireEvent.click(screen.getAllByText('Add Card')[column])
  fireEvent.change(box()!, { target: { value: text } })
}
const columnOf = () => box()!.closest('.rounded-xl')!.querySelector('h3')!.textContent

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  sessionStorage.clear()
  reload.mockReset()
  h.create.mockReset().mockReturnValue(new Promise(() => {}))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useRetroStore.getState().reset() })

describe('writing', () => {
  it('the open box comes back with its text, in its column, once', async () => {
    await open(WritePhase)
    write(1, 'Not sent yet')
    expect(reloadKeepingText(reload)).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
    await open(WritePhase)
    expect(box()?.value).toBe('Not sent yet')
    expect(columnOf()).toBe('Stop')
    expect(sessionStorage).toHaveLength(0)
    await open(WritePhase)
    expect(box()).toBeNull()
  })
  it('an edit that was not saved comes back', async () => {
    await open(WritePhase)
    fireEvent.click(await screen.findByLabelText('Edit card'))
    fireEvent.change(screen.getByDisplayValue('Saved'), { target: { value: 'Saved, and more' } })
    reloadKeepingText(reload)
    await open(WritePhase)
    expect(screen.getByDisplayValue('Saved, and more')).toBeTruthy()
  })
  it('edits that were waiting behind the blocked request come back one after another, unless saved after all', async () => {
    const before = [card('c1', 'One'), card('c2', 'Two'), card('c3', 'Three')]
    await open(WritePhase, { cards: before })
    for (const text of ['One', 'Two', 'Three']) {
      fireEvent.click((await screen.findAllByLabelText('Edit card'))[before.findIndex((c) => c.content === text)])
      fireEvent.change(screen.getByDisplayValue(text), { target: { value: `${text} changed` } })
      fireEvent.keyDown(screen.getByDisplayValue(`${text} changed`), { key: 'Enter' })
    }
    reloadKeepingText(reload)
    await open(WritePhase, { cards: [before[0], card('c2', 'Two changed'), before[2]] })
    fireEvent.keyDown(screen.getByDisplayValue('One changed'), { key: 'Enter' })
    fireEvent.keyDown(screen.getByDisplayValue('Three changed'), { key: 'Escape' })
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
  })
  it('cards that were waiting behind the blocked request come back one after another', async () => {
    await open(WritePhase)
    for (const text of ['First', 'Second']) {
      write(0, text)
      await act(async () => { fireEvent.click(screen.getByText('Add')) })
    }
    write(2, 'Third')
    const [first] = h.create.mock.calls
    reloadKeepingText(reload)
    await open(WritePhase, { cards: [{ ...card(first[3], 'First'), column_name: 'Start' }] }) // this one had been saved after all
    expect([box()?.value, columnOf()]).toEqual(['Third', 'Continue'])
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect([box()?.value, columnOf()]).toEqual(['Second', 'Start'])
    fireEvent.click(screen.getByText('Cancel'))
    expect(box()).toBeNull()
  })
  it('nothing is stored when nothing is unsent, nor another person’s card', async () => {
    await open(WritePhase, { cards: [card('c2', '', 'u2')] })
    act(() => useRetroStore.getState().applyBroadcastCard(card('c3', '', 'u2') as never))
    reloadKeepingText(reload)
    expect(sessionStorage).toHaveLength(0)
    expect(reload).toHaveBeenCalledOnce()
  })
  it('it stays in its own retro, and only for ten minutes', async () => {
    await open(WritePhase)
    write(0, 'Not sent yet')
    reloadKeepingText(reload)
    await open(WritePhase, { id: 'r2' })
    expect(box()).toBeNull()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    await open(WritePhase)
    expect(box()).toBeNull()
  })
  it('if the text cannot be stored, the page is not reloaded', async () => {
    await open(WritePhase)
    write(0, 'Not sent yet')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(reloadKeepingText(reload)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(box()?.value).toBe('Not sent yet')
  })
})

it('discussing: the action item comes back with its due date', async () => {
  await open(DiscussPhase)
  await waitFor(() => action())
  fireEvent.change(action(), { target: { value: 'Shorten the plan' } })
  fireEvent.change(screen.getByLabelText('Due date', { selector: 'input' }), { target: { value: '2026-02-03' } })
  reloadKeepingText(reload)
  await open(DiscussPhase)
  await waitFor(() => expect(action().value).toBe('Shorten the plan'))
  expect((screen.getByLabelText('Due date', { selector: 'input' }) as HTMLInputElement).value).toBe('2026-02-03')
})
