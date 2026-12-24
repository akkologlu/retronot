/** Sending a new card: from the first moment the page is there, once, and never without a word. Synthetic data. */
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RetroInitializer from '@/components/retro/retro-initializer'
import WritePhase from '@/components/retro/phases/write-phase'
import { CARD_WRITE_TIMEOUT_MS } from '@/lib/store/card-write-queue'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ create: vi.fn(), getUser: vi.fn(), error: vi.fn(), warning: vi.fn(), lookup: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { getUser: h.getUser },
    from: () => ({ select: () => ({ in: async () => ({ data: [] }) }) }),
    rpc: () => ({ eq: () => ({ maybeSingle: h.lookup }) }),
  }),
}))
vi.mock('@/app/actions/card', () => ({ createCard: h.create }))
vi.mock('@/hooks/use-retro-realtime', () => ({ useRetroRealtime: vi.fn() }))
vi.mock('@/hooks/use-same-account', () => ({ useSameAccount: vi.fn() }))
vi.mock('@/hooks/use-block-back-navigation', () => ({ useBlockBackNavigation: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), usePathname: () => '/retro/r1/board' }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/components/retro/phase-timer', () => ({ default: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.error, warning: h.warning, success: vi.fn() } }))

const ME = 'u1'
const store = () => useRetroStore.getState()
const retro = (phase = 'write') => ({ id: 'r1', phase, template_type: 'start-stop-continue', moderator_id: 'u2', created_by: 'u2', config: {}, phase_started_at: null }) as never
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const enter = (more = {}) => fireEvent.keyDown(box()!, { key: 'Enter', ...more })
const write = (text: string, column = 0) => {
  fireEvent.click(screen.getAllByText('Add Card')[column])
  fireEvent.change(box()!, { target: { value: text } })
}
const phase = (name: string) => act(async () => useRetroStore.setState({ retro: retro(name) }))
const answered = (id: string, content: string) => ({ card: { id, retro_id: 'r1', content, column_name: 'Start', author_id: ME, participant_id: null, group_id: null, author_revealed: false, created_at: '2026-01-01T00:00:00Z' } })
const saves = () => h.create.mockImplementation(async (_retro: string, content: string, _column: string, id: string) => answered(id, content))

function Page() {
  const showing = useRetroStore((s) => s.retro?.phase)
  return (
    <>
      <RetroInitializer retro={retro()} participants={[]} cards={[]} groups={[]} votes={[]} actionItems={[]} userId={ME} />
      {showing === 'write' ? <WritePhase /> : <p>Another phase</p>}
    </>
  )
}
/** The page as the server sends it, with the account that the server has checked. */
const open = () => { store().beginCardSync('r1', ME); render(<Page />) }

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  for (const mock of Object.values(h)) mock.mockReset()
  h.getUser.mockReturnValue(new Promise(() => {})) // the browser's own question is never answered
  h.lookup.mockResolvedValue({ data: null, error: null })
  h.create.mockReturnValue(new Promise(() => {}))
  store().reset()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); store().reset() })

describe('right after the page has opened', () => {
  it('Enter sends the card, however slow the sign-in service is', async () => {
    saves()
    open()
    write('First thought')
    await act(async () => { enter() })
    expect(h.create).toHaveBeenCalledExactlyOnceWith('r1', 'First thought', 'Start', expect.any(String))
    expect(store().cards).toMatchObject([{ content: 'First thought', author_id: ME }])
    expect(box()).toBeNull()
  })
  it('so does the Add button', async () => {
    saves()
    open()
    write('First thought')
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(h.create).toHaveBeenCalledOnce()
  })
  it('the page does not ask again who is here', () => {
    open()
    expect(h.getUser).not.toHaveBeenCalled()
  })
  it('text that was not sent when the phase ends is back when writing resumes', async () => {
    open()
    write('Half a thought', 1)
    await phase('group')
    expect(box()).toBeNull()
    await phase('write')
    expect(box()?.value).toBe('Half a thought')
    expect(h.create).not.toHaveBeenCalled()
  })
  it('without a known user nothing is sent, that is said, and the text stays', async () => {
    open()
    act(() => useRetroStore.setState({ userId: null }))
    write('Whose thought')
    await act(async () => { enter() })
    expect(h.create).not.toHaveBeenCalled()
    expect(h.error).toHaveBeenCalledOnce()
    expect(box()?.value).toBe('Whose thought')
  })
})

describe('when it does not work', () => {
  it('a login that has ended is reported, and the text returns to its box', async () => {
    h.create.mockResolvedValue({ error: 'Not authenticated' })
    open()
    write('Keep this')
    await act(async () => { enter() })
    expect(h.error).toHaveBeenCalledExactlyOnceWith('Not authenticated')
    expect(box()?.value).toBe('Keep this')
    expect(store().cards).toEqual([])
    expect(h.create).toHaveBeenCalledOnce()
  })
  it('on a slow connection the card is shown at once, and sent only once', async () => {
    vi.useFakeTimers()
    open()
    write('Slow line')
    await act(async () => { enter() })
    expect(store().cards).toMatchObject([{ content: 'Slow line' }])
    await act(async () => { await vi.advanceTimersByTimeAsync(CARD_WRITE_TIMEOUT_MS + 100) })
    expect(h.warning).toHaveBeenCalledOnce()
    expect(store().cards).toMatchObject([{ content: 'Slow line' }])
    expect(h.create).toHaveBeenCalledOnce()
  })
  it('a phase that changes back and forth meanwhile neither repeats nor loses the card', async () => {
    let answer!: (value: unknown) => void
    h.create.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    open()
    write('Just in time')
    await act(async () => { enter() })
    const { id } = store().cards[0]
    for (const name of ['group', 'write', 'group', 'write']) await phase(name)
    await act(async () => answer(answered(id, 'Just in time')))
    expect(store().cards).toMatchObject([{ id, content: 'Just in time' }])
    expect(box()).toBeNull()
    expect(h.create).toHaveBeenCalledOnce()
  })
})

describe('one card for each submission', () => {
  it.each<[string, () => void]>([
    ['Enter twice', () => { const el = box()!; fireEvent.keyDown(el, { key: 'Enter' }); fireEvent.keyDown(el, { key: 'Enter' }) }],
    ['the button twice', () => { const el = screen.getByText('Add'); fireEvent.click(el); fireEvent.click(el) }],
    ['Enter and the button', () => { const [el, add] = [box()!, screen.getByText('Add')]; fireEvent.keyDown(el, { key: 'Enter' }); fireEvent.click(add) }],
  ])('%s, before the page has caught up', async (_what, twice) => {
    open()
    write('Only once')
    await act(async () => twice())
    expect(h.create).toHaveBeenCalledOnce()
    expect(store().cards).toHaveLength(1)
  })
  it('a held key sends neither the next waiting text nor an empty line', async () => {
    open()
    act(() => store().keepUnsavedTexts(['One', 'Two'].map((content) => ({ retroId: 'r1', userId: ME, column: 'Start', content }))))
    expect(box()?.value).toBe('One')
    await act(async () => { enter() })
    expect(box()?.value).toBe('Two')
    const held = createEvent.keyDown(box()!, { key: 'Enter', repeat: true })
    await act(async () => { fireEvent(box()!, held) })
    expect(held.defaultPrevented).toBe(true)
    expect(box()?.value).toBe('Two')
    expect(h.create).toHaveBeenCalledOnce()
  })
  it('the same text can be sent again as another card', async () => {
    saves()
    open()
    for (let i = 0; i < 2; i++) {
      write('Again')
      await act(async () => { enter() })
    }
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(store().cards).toHaveLength(2)
  })
  it('after an empty text was refused, the next one is sent', async () => {
    saves()
    open()
    write('   ')
    await act(async () => { enter() })
    expect(h.error).toHaveBeenCalledOnce()
    await act(async () => { enter() })
    expect(h.error).toHaveBeenCalledTimes(2)
    fireEvent.change(box()!, { target: { value: 'Now with words' } })
    await act(async () => { enter() })
    expect(h.create).toHaveBeenCalledOnce()
  })
})

describe('Enter that does not mean "send"', () => {
  it.each<[string, object]>([
    ['Shift+Enter, a new line', { shiftKey: true }],
    ['choosing a word in an input method', { isComposing: true }],
    ['the same in Safari, which says so only by the key code', { keyCode: 229 }],
  ])('%s', async (_what, more) => {
    open()
    write('Not yet')
    const event = createEvent.keyDown(box()!, { key: 'Enter', ...more })
    await act(async () => { fireEvent(box()!, event) })
    expect(event.defaultPrevented).toBe(false)
    expect(h.create).not.toHaveBeenCalled()
    expect(box()?.value).toBe('Not yet')
  })
})
