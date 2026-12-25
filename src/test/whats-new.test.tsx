/** The "What's new" window: who gets it, that it comes once, and that it tells only of what there is. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WhatsNew } from '@/components/whats-new/whats-new'
import { WhatsNewDialog } from '@/components/whats-new/whats-new-dialog'
import { setCookieChoice } from '@/lib/cookie-choice'
import { hasNews, NEWS, SEEN_KEY } from '@/lib/whats-new'

type Answer = { data: unknown; error: { code: string; message?: string } | null; status: number }
const h = vi.hoisted(() => ({ rpc: vi.fn(), updateUser: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: h.rpc, auth: { updateUser: h.updateUser } }) }))

const TITLE = 'Make your retros more fun!'
const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
const opened = () => screen.findByRole('dialog', { name: TITLE })
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const titles = (dialog: HTMLElement) => NEWS.features.filter(({ title }) => dialog.textContent!.includes(title)).map(({ scene }) => scene)

/** The database with everything; a test can take some away. */
const MISSING: Answer = { data: null, error: { code: 'PGRST202' }, status: 404 }
const offers = (...parts: string[]): Answer => ({ data: parts, error: null, status: 200 })
const database = (answer: Answer = offers('mood', 'polls', 'reactions', 'themes')) =>
  h.rpc.mockImplementation(async (name: string) => (name === 'playful_offers' ? answer : MISSING))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', 'on')
  h.updateUser.mockResolvedValue({ error: null })
  database()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('who gets the news', () => {
  const before = '2026-01-01T00:00:00Z'
  it.each([
    ['an account from before', { created_at: before }, true],
    ['one that saw the news before these', { created_at: before, user_metadata: { [SEEN_KEY]: '2026-12' } }, true],
    ['one that has seen these', { created_at: before, user_metadata: { [SEEN_KEY]: NEWS.id } }, false],
    ['a new account', { created_at: '2099-01-01T00:00:00Z' }, false],
  ])('%s: %s', (_who, user, expected) => {
    expect(hasNews(user)).toBe(expected)
  })
})

describe('what it tells', () => {
  it('all five, when all are there', async () => {
    render(<WhatsNew />)
    const dialog = await opened()
    for (const { title, text } of NEWS.features) {
      expect(dialog).toHaveTextContent(title)
      expect(dialog).toHaveTextContent(text)
    }
    expect(titles(dialog)).toHaveLength(5)
    expect(dialog).toHaveFocus()
    expect(h.updateUser).not.toHaveBeenCalled()
  })

  it('nothing about live reactions where the build has them switched off', async () => {
    vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', '')
    render(<WhatsNew />)
    expect(titles(await opened())).toEqual(['mood', 'designs', 'reactions', 'polls'])
  })

  it('  … and none of their pictures, on the whole way round', async () => {
    vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', '')
    render(<WhatsNew />)
    const dialog = await opened()
    const pictures = new Set<string | null>()
    const look = () => dialog.querySelectorAll('[data-scene]').forEach((scene) => pictures.add(scene.getAttribute('data-scene')))
    look()
    for (const button of screen.getAllByRole('button', { pressed: false })) {
      fireEvent.click(button)
      await waitFor(() => { look(); expect(dialog.querySelector('[data-scene]')!.getAttribute('data-scene')).toBe(NEWS.features.find(({ title }) => button.textContent!.startsWith(title))!.scene) })
    }
    expect([...pictures]).toEqual(['mood', 'designs', 'reactions', 'polls'])
  })

  it('says for moods and polls that results need three people', () => {
    for (const scene of ['mood', 'polls']) expect(NEWS.features.find((f) => f.scene === scene)!.text).toMatch(/Results are shown only when at least three people respond/)
  })

  it('nothing about a part that the database does not have', async () => {
    database(offers('mood', 'reactions', 'something new'))
    render(<WhatsNew />)
    expect(titles(await opened())).toEqual(['mood', 'live', 'reactions'])
  })

  it.each<[string, () => void]>([
    ['none of it is there', () => { vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', ''); database(offers()) }],
    ['the database is the one from before', () => { vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', ''); database(MISSING) }],
    ['the session has expired', () => database({ data: null, error: { code: 'PGRST301' }, status: 401 })],
    ['there is no connection', () => { database({ data: null, error: { code: '' }, status: 0 }) }],
  ])('nothing at all when %s, and it stays unseen', async (_why, arrange) => {
    arrange()
    render(<WhatsNew />)
    await settled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.updateUser).not.toHaveBeenCalled()
  })
})

describe('closing it', () => {
  it.each<[string, () => void]>([
    ['Got it', () => fireEvent.click(screen.getByRole('button', { name: 'Got it' }))],
    ['Close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('%s: it does not come again, here or on another device', async (_how, close) => {
    render(<WhatsNew />)
    await opened()
    close()
    await closed()
    expect(h.updateUser.mock.calls).toEqual([[{ data: { [SEEN_KEY]: NEWS.id } }]])
  })

  it('stays closed when "seen" cannot be saved', async () => {
    h.updateUser.mockRejectedValue(new Error('offline'))
    render(<WhatsNew />)
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await settled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

it('does not wait for the cookie banner', async () => {
  setCookieChoice(null)
  render(<WhatsNew />)
  await opened()
})

describe('the pictures', () => {
  const dialog = () => <WhatsNewDialog features={NEWS.features} onClose={() => {}} />
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent)
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('go round once and stop at the first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render(dialog())
    const order = [pressed()]
    for (let i = 0; i < 7; i++) {
      await pass(3_600)
      order.push(pressed())
    }
    expect(order.map(([text]) => NEWS.features.findIndex(({ title }) => text!.startsWith(title)))).toEqual([0, 1, 2, 3, 4, 0, 0, 0])
  })

  it('stay with the one that was chosen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render(dialog())
    fireEvent.click(screen.getByRole('button', { name: /Quick polls/ }))
    await pass(10_000)
    expect(pressed()).toEqual([expect.stringContaining('Quick polls')])
  })

  it('follow the mouse once it moves, not one that rests where the window opens', () => {
    render(dialog())
    const second = screen.getByRole('button', { name: /Card moods/ })
    fireEvent.pointerEnter(second, { pointerType: 'mouse' })
    expect(pressed()).toEqual([expect.stringContaining('Mood check-in')])
    fireEvent(second, Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }))
    expect(pressed()).toEqual([expect.stringContaining('Card moods')])
  })
})
