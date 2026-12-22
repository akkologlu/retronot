/** CR-05: text that was not sent survives the reload the user asks for, and is not kept for anything else. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import WritePhase from '@/components/retro/phases/write-phase'
import { reloadKeepingText } from '@/lib/kept-text'
import { useRetroStore } from '@/lib/store/retro-store'

const ME = 'u1'
const START = '2026-01-01T10:00:00.000Z'
const LATER = '2026-01-01T10:20:00.000Z'
const h = vi.hoisted(() => ({ create: vi.fn(), getUser: vi.fn() }))
const signIn = (id: string | null) => h.getUser.mockImplementation(async () => ({ data: { user: id && { id } } }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: h.getUser } }) }))
vi.mock('@/app/actions/card', () => ({ createCard: h.create, updateCardContent: () => new Promise(() => {}) }))
vi.mock('@/app/actions/retro', () => ({ setDiscussionCard: async () => ({ success: true }) }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/lib/ai', () => ({ draftActionItem: vi.fn() }))

const card = (id: string, content: string, author_id = ME) => ({ id, retro_id: 'r1', column_name: 'Stop', content, author_id, group_id: null, author_revealed: false, participant_id: null, created_at: '2026-01-01T00:00:00Z' })
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const action = () => screen.getByPlaceholderText('Add an action item...') as HTMLInputElement
const reload = vi.fn()

/** The page as it opens: the store is filled by the server, then the phase is shown. */
async function open(Phase: () => React.ReactNode, more: { cards?: object[]; id?: string; start?: string | null } = {}) {
  cleanup()
  const phase = Phase === WritePhase ? 'write' : 'discuss'
  useRetroStore.getState().reset()
  useRetroStore.getState().beginCardSync('r1')
  useRetroStore.setState({
    retro: { id: more.id ?? 'r1', phase, template_type: 'start-stop-continue', moderator_id: ME, created_by: ME, config: {}, phase_started_at: more.start === undefined ? START : more.start, current_discussion_card_id: 'c1' } as never,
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
  signIn(ME)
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

describe('CR-10: a kept text belongs to one person and one visit', () => {
  const keep = async (start?: string | null) => {
    await open(WritePhase, { start })
    write(1, 'Not sent yet')
    expect(reloadKeepingText(reload)).toBe(true)
  }
  const plan = () => screen.queryByPlaceholderText('Add an action item...') as HTMLInputElement | null

  it('another account in the same tab does not get to see it; the first one still does', async () => {
    await keep()
    signIn('u2')
    await open(WritePhase)
    expect(box()).toBeNull()
    expect(document.body.textContent).not.toContain('Not sent yet')
    signIn(ME)
    await open(WritePhase)
    expect(box()?.value).toBe('Not sent yet')
  })
  it('the same for an action item', async () => {
    await open(DiscussPhase)
    fireEvent.change(plan()!, { target: { value: 'Shorten the plan' } })
    reloadKeepingText(reload)
    signIn('u2')
    await open(DiscussPhase)
    act(() => useRetroStore.setState({ retro: { ...useRetroStore.getState().retro!, moderator_id: 'u2' } }))
    expect(plan()?.value).toBe('')
    signIn(ME)
    await open(DiscussPhase)
    expect(plan()?.value).toBe('Shorten the plan')
  })
  it('a later visit of the same phase starts empty', async () => {
    await keep()
    await open(WritePhase, { start: LATER })
    expect(box()).toBeNull()
  })
  it('a visit with and one without a start are different ones', async () => {
    await keep(null)
    await open(WritePhase)
    expect(box()).toBeNull()
    await open(WritePhase, { start: null })
    expect(box()?.value).toBe('Not sent yet')
  })
  it('the same person in the same visit gets it back, however the start is written', async () => {
    await keep()
    await open(WritePhase, { start: '2026-01-01T10:00:00+00:00' })
    expect(box()?.value).toBe('Not sent yet')
    expect(sessionStorage).toHaveLength(0)
  })
  it('it waits, untouched, until it is known who is here', async () => {
    await keep()
    let answer: (value: unknown) => void = () => {}
    h.getUser.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await open(WritePhase)
    expect(box()).toBeNull()
    expect(sessionStorage).toHaveLength(1)
    await act(async () => answer({ data: { user: { id: ME } } }))
    expect(box()?.value).toBe('Not sent yet')
    expect(sessionStorage).toHaveLength(0)
  })
  it('nor is it used up when nobody is signed in', async () => {
    await keep()
    signIn(null)
    await open(WritePhase)
    expect([box(), sessionStorage.length]).toEqual([null, 1])
  })
  it('it does not replace what was typed before that was known, but comes next', async () => {
    await keep()
    let answer: (value: unknown) => void = () => {}
    h.getUser.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await open(WritePhase)
    write(0, 'Typed at once')
    await act(async () => answer({ data: { user: { id: ME } } }))
    expect([box()?.value, columnOf()]).toEqual(['Typed at once', 'Start'])
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect([box()?.value, columnOf()]).toEqual(['Not sent yet', 'Stop'])
  })
  it('no reload while it is not known whose text it is', async () => {
    signIn(null)
    await open(WritePhase)
    write(0, 'Not sent yet')
    expect(reloadKeepingText(reload)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  const at = Date.now()
  it.each<[string, string]>([
    ['no JSON', '{'],
    ['a number', '5'],
    ['no value', JSON.stringify({ at })],
    ['another shape', JSON.stringify({ at, value: { boxes: [{ column: 1 }], edits: 'x' } })],
    ['a list instead of an object', JSON.stringify({ at, value: [] })],
    ['no time', JSON.stringify({ value: { boxes: [{ column: 'Stop', content: 'Bad' }], edits: [] } })],
    ['a time in the future', JSON.stringify({ at: at + 86_400_000, value: { boxes: [{ column: 'Stop', content: 'Bad' }], edits: [] } })],
    ['an expired time', JSON.stringify({ at: at - 600_001, value: { boxes: [{ column: 'Stop', content: 'Bad' }], edits: [] } })],
  ])('stored data with %s is thrown away, and the phase works', async (_what, stored) => {
    await keep()
    sessionStorage.setItem(sessionStorage.key(0)!, stored)
    await open(WritePhase)
    expect(box()).toBeNull()
    expect(sessionStorage).toHaveLength(0)
    write(0, 'New')
    expect(box()?.value).toBe('New')
  })
  it('expired text of somebody else does not stay in the tab either', async () => {
    await keep()
    signIn('u2')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    await open(WritePhase)
    expect(sessionStorage).toHaveLength(0)
  })
  it('without any storage the phase works, and text is not lost by a reload', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('denied') })
    await open(WritePhase)
    write(0, 'New')
    expect(box()?.value).toBe('New')
    expect(reloadKeepingText(reload)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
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
