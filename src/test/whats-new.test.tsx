/** The "What's new" window: who gets it, that it comes once, and the question about notifications in it. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WhatsNew } from '@/components/whats-new/whats-new'
import { WhatsNewDialog } from '@/components/whats-new/whats-new-dialog'
import { getChoice, setChoice } from '@/lib/push/browser'
import { hasNews, NEWS, SEEN_KEY } from '@/lib/whats-new'
import { fakePushBrowser, noPushBrowser, PUBLIC_KEY } from './helpers/fake-push'

const h = vi.hoisted(() => ({
  path: '/dashboard', rpc: vi.fn(), updateUser: vi.fn(), upsert: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
  settings: null as null | { enabled: boolean; prompt_dismissed_at: string | null }, teams: [{ team_id: 't1' }],
}))
vi.mock('sonner', () => ({ toast: h.toast }))
vi.mock('next/navigation', () => ({ usePathname: () => h.path }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    rpc: h.rpc,
    auth: { updateUser: h.updateUser },
    from: () => {
      const read = { eq: () => read, maybeSingle: async () => ({ data: h.settings, error: null }), limit: async () => ({ data: h.teams, error: null }) }
      return { select: () => read, upsert: h.upsert }
    },
  }),
}))

const TITLE = 'What’s new in RetroNot'
const news = (publicKey: string | null = PUBLIC_KEY) => <WhatsNew userId="ana" publicKey={publicKey} />
const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
const opened = () => screen.findByRole('dialog', { name: TITLE })
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const seen = [[{ data: { [SEEN_KEY]: NEWS.id } }]]

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('retronot-cookie-consent', '{"essential":true}')
  vi.clearAllMocks()
  h.rpc.mockResolvedValue({ error: null })
  h.updateUser.mockResolvedValue({ error: null })
  h.upsert.mockResolvedValue({ error: null })
  Object.assign(h, { path: '/dashboard', settings: null, teams: [{ team_id: 't1' }] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('who gets the news', () => {
  const before = '2026-01-01T00:00:00Z'
  it.each([
    ['an account from before', { created_at: before }, true],
    ['one that saw the news before these', { created_at: before, user_metadata: { [SEEN_KEY]: '2026-01' } }, true],
    ['one that has seen these', { created_at: before, user_metadata: { [SEEN_KEY]: NEWS.id } }, false],
    ['a new account', { created_at: '2099-01-01T00:00:00Z' }, false],
  ])('%s: %s', (_who, user, expected) => {
    expect(hasNews(user)).toBe(expected)
  })
})

describe('with the question', () => {
  it('shows all features, and the browser does not ask by itself', async () => {
    const browser = fakePushBrowser()
    render(news())
    const dialog = await opened()
    for (const { title, text } of NEWS.features) {
      expect(dialog).toHaveTextContent(title)
      expect(dialog).toHaveTextContent(text)
    }
    expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy#notifications')
    expect(dialog).toHaveFocus()
    expect(browser.requestPermission).not.toHaveBeenCalled()
    expect(h.updateUser).not.toHaveBeenCalled()
  })

  it('Enable: the browser asks, notifications are on, the news are seen', async () => {
    const browser = fakePushBrowser()
    render(news())
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }))
    await closed()
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled())
    expect(browser.requestPermission).toHaveBeenCalledTimes(1)
    expect(getChoice('ana')).toBe('on')
    expect(h.updateUser.mock.calls).toEqual(seen)
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it.each<[string, () => void]>([
    ['Maybe later', () => fireEvent.click(screen.getByRole('button', { name: 'Maybe later' }))],
    ['Close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('%s: nobody asks again, here or on another device', async (_how, close) => {
    const browser = fakePushBrowser()
    render(news())
    await opened()
    close()
    await closed()
    expect(getChoice('ana')).toBe('off')
    expect(h.upsert.mock.calls).toEqual([[{ user_id: 'ana', prompt_dismissed_at: expect.any(String) }]])
    expect(h.updateUser.mock.calls).toEqual(seen)
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })

  it('stays closed when "seen" cannot be saved', async () => {
    fakePushBrowser()
    h.updateUser.mockRejectedValue(new Error('offline'))
    render(news())
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Maybe later' }))
    await settled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('without the question', () => {
  it.each<[string, () => void]>([
    ['dismissed on another device', () => { h.settings = { enabled: true, prompt_dismissed_at: '2026-12-01' } }],
    ['no team', () => { h.teams = [] }],
    ['already on in this browser', () => setChoice('ana', 'on')],
    ['blocked in the browser', () => { fakePushBrowser({ permission: 'denied' }) }],
    ['a browser without push', noPushBrowser],
    ['on the settings page', () => { h.path = '/settings' }],
  ])('%s: only the news, and closing them is no answer', async (_why, arrange) => {
    fakePushBrowser()
    arrange()
    const choice = getChoice('ana')
    render(news())
    await opened()
    expect(screen.queryByRole('button', { name: 'Enable notifications' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await closed()
    expect(h.updateUser.mock.calls).toEqual(seen)
    expect(h.upsert).not.toHaveBeenCalled()
    expect(getChoice('ana')).toBe(choice)
  })

  it('where notifications are not set up, they are not among the news', async () => {
    render(news(null))
    const dialog = await opened()
    expect(dialog).not.toHaveTextContent('Get notified')
    expect(dialog).toHaveTextContent('Faster retros')
  })
})

it('waits for the cookie banner, and comes on the page after it', async () => {
  localStorage.removeItem('retronot-cookie-consent')
  fakePushBrowser()
  const { rerender } = render(news())
  await settled()
  expect(screen.queryByRole('dialog')).toBeNull()
  localStorage.setItem('retronot-cookie-consent', '{"essential":true}')
  h.path = '/teams'
  rerender(news())
  await opened()
})

describe('the pictures', () => {
  const dialog = () => <WhatsNewDialog features={NEWS.features} asks enabling={false} onEnable={() => {}} onClose={() => {}} />
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent)
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('go round once and stop at the first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render(dialog())
    const order = [pressed()]
    for (let i = 0; i < 6; i++) {
      await pass(3_600)
      order.push(pressed())
    }
    expect(order.map(([text]) => NEWS.features.findIndex(({ title }) => text!.startsWith(title)))).toEqual([0, 1, 2, 3, 0, 0, 0])
  })

  it('stay with the one that was chosen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render(dialog())
    fireEvent.click(screen.getByRole('button', { name: /Faster retros/ }))
    await pass(10_000)
    expect(pressed()).toEqual([expect.stringContaining('Faster retros')])
  })

  it('follow the mouse once it moves, not one that rests where the window opens', () => {
    render(dialog())
    const votes = screen.getByRole('button', { name: /Faster retros/ })
    fireEvent.pointerEnter(votes, { pointerType: 'mouse' })
    expect(pressed()).toEqual([expect.stringContaining('Get notified')])
    fireEvent(votes, Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }))
    expect(pressed()).toEqual([expect.stringContaining('Faster retros')])
  })
})
