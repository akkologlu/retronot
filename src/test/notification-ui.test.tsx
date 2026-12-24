/** The question after login, the settings, and the message inside the page. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationSettings } from '@/app/(dashboard)/settings/_components/notification-settings'
import { NotificationListener } from '@/components/notifications/notification-listener'
import { NotificationPrompt } from '@/components/notifications/notification-prompt'
import { setCookieChoice } from '@/lib/cookie-choice'
import { getChoice, setChoice } from '@/lib/push/browser'
import { fakePushBrowser, noPushBrowser, PUBLIC_KEY } from './helpers/fake-push'

const h = vi.hoisted(() => ({
  rpc: vi.fn(), test: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }), path: '/dashboard',
  settings: null as null | { enabled: boolean; prompt_dismissed_at: string | null }, teams: [{ team_id: 't1' }], failRead: false, failWrite: false,
  writes: [] as unknown[],
}))
vi.mock('sonner', () => ({ toast: h.toast }))
vi.mock('next/navigation', () => ({ usePathname: () => h.path }))
vi.mock('@/app/actions/notifications', () => ({ sendTestNotification: h.test }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    rpc: h.rpc,
    from: (table: string) => {
      const write = (kind: string, values?: unknown) => {
        const done = Promise.resolve({ error: h.failWrite ? { code: 'x' } : null })
        const where: unknown[] = []
        h.writes.push([table, kind, values ?? where])
        const chain = Object.assign(done, { eq: (_c: string, v: unknown) => { where.push(v); return chain } })
        return chain
      }
      const error = h.failRead ? { code: 'PGRST205' } : null
      const read = { eq: () => read, maybeSingle: async () => ({ data: h.settings, error }), limit: async () => ({ data: h.teams, error }) }
      return { select: () => read, upsert: (v: unknown) => write('upsert', v), insert: (v: unknown) => write('insert', v), delete: () => write('delete') }
    },
  }),
}))

beforeEach(() => {
  localStorage.clear()
  setCookieChoice('essential')
  vi.clearAllMocks()
  h.rpc.mockResolvedValue({ error: null })
  h.test.mockResolvedValue({})
  Object.assign(h, { path: '/dashboard', settings: null, teams: [{ team_id: 't1' }], failRead: false, failWrite: false, writes: [] })
})
afterEach(() => vi.unstubAllGlobals())

const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const TITLE = 'Never miss a retrospective'
const prompt = () => <NotificationPrompt userId="ana" publicKey={PUBLIC_KEY} />

it('waits for the cookie banner, and comes once it is answered', async () => {
  setCookieChoice(null)
  fakePushBrowser()
  render(prompt())
  await settled()
  expect(screen.queryByText(TITLE)).toBeNull()
  act(() => setCookieChoice('essential'))
  await screen.findByText(TITLE)
})

describe('the question after login', () => {
  it('asks once somebody could want it, without the question of the browser and without taking the page', async () => {
    const browser = fakePushBrowser()
    render(prompt())
    expect(await screen.findByRole('region', { name: TITLE })).toHaveTextContent(
      'Get notified when someone starts a new retrospective in your team, even when RetroNot is closed.')
    expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy#notifications')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })

  it('Enable: the browser asks, and it is on', async () => {
    const browser = fakePushBrowser()
    render(prompt())
    fireEvent.click(await screen.findByRole('button', { name: 'Enable notifications' }))
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
    expect(browser.requestPermission).toHaveBeenCalledTimes(1)
    expect(h.toast.success).toHaveBeenCalled()
    expect(getChoice('ana')).toBe('on')
  })

  it.each(['Maybe later', 'Close'])('%s: is remembered here and for the other devices', async (button) => {
    const browser = fakePushBrowser()
    const { unmount } = render(prompt())
    fireEvent.click(await screen.findByRole('button', { name: button }))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(h.writes).toEqual([['notification_settings', 'upsert', { user_id: 'ana', prompt_dismissed_at: expect.any(String) }]])
    expect(browser.requestPermission).not.toHaveBeenCalled()
    unmount()
    render(prompt())
    await settled()
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it('the browser gives no answer, like Edge with its bell: says where to look, and starts once it is allowed there', async () => {
    const browser = fakePushBrowser({ answer: 'default' })
    render(<>{prompt()}<NotificationListener userId="ana" publicKey={PUBLIC_KEY} /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Enable notifications' }))
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
    expect(h.toast.warning).toHaveBeenCalledWith('Your browser has not allowed notifications yet', expect.objectContaining({ description: expect.stringContaining('bell') }))
    // Nobody said "later": the other devices may still ask.
    expect(h.writes).toEqual([])
    act(() => browser.decide('granted'))
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Notifications are on for this browser', expect.anything()))
    expect(browser.state.subscription).not.toBeNull()
  })

  it('Block: says where to change it, and does not come back', async () => {
    fakePushBrowser({ answer: 'denied' })
    const { unmount } = render(prompt())
    fireEvent.click(await screen.findByRole('button', { name: 'Enable notifications' }))
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Your browser blocks notifications for RetroNot', expect.anything()))
    unmount()
    render(prompt())
    await settled()
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it('the browser does not confirm: says that it goes on, and does not ask again', async () => {
    fakePushBrowser().state.failSubscribe = true
    render(prompt())
    fireEvent.click(await screen.findByRole('button', { name: 'Enable notifications' }))
    await waitFor(() => expect(h.toast.warning).toHaveBeenCalledWith('Notifications are not ready yet', expect.anything()))
    expect(getChoice('ana')).toBe('on')
  })

  it.each<[string, () => void]>([
    ['dismissed on another device', () => { h.settings = { enabled: true, prompt_dismissed_at: '2026-12-01' } }],
    ['switched off for the account', () => { h.settings = { enabled: false, prompt_dismissed_at: null } }],
    ['no team', () => { h.teams = [] }],
    ['the database does not know notifications yet', () => { h.failRead = true }],
    ['already on in this browser', () => setChoice('ana', 'on')],
    ['blocked in the browser', () => { fakePushBrowser({ permission: 'denied' }) }],
    ['a browser without push', noPushBrowser],
    ['on the settings page', () => { h.path = '/settings' }],
  ])('does not ask: %s', async (_why, arrange) => {
    fakePushBrowser()
    arrange()
    render(prompt())
    await settled()
    expect(screen.queryByText(TITLE)).toBeNull()
  })
})

describe('settings', () => {
  const open = async (props = {}) => {
    render(<NotificationSettings userId="ana" publicKey={PUBLIC_KEY} initialEnabled initialTeams={[{ id: 't1', name: 'Falcon', muted: false }, { id: 't2', name: 'Orion', muted: true }]} {...props} />)
    await settled()
  }
  const toggle = (name: string) => screen.getByRole('switch', { name })
  const value = (term: string) => within(screen.getByText(term).parentElement!).getByRole('definition').textContent

  it('shows the real state, turns this browser on, tests it and turns it off', async () => {
    const browser = fakePushBrowser()
    await open()
    expect([value('Browser permission'), value('Status')]).toEqual(['Not decided yet', 'Not subscribed'])
    expect(screen.queryByRole('button', { name: /test/ })).toBeNull()
    fireEvent.click(toggle('This browser'))
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test notification' }))
    expect([value('Browser permission'), value('Status')]).toEqual(['Allowed', 'Subscribed'])
    await waitFor(() => expect(h.test).toHaveBeenCalledWith(browser.state.subscription!.endpoint))
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Test notification sent', expect.anything()))
    fireEvent.click(toggle('This browser'))
    await waitFor(() => expect(value('Status')).toBe('Not subscribed'))
    expect(browser.state.subscription).toBeNull()
  })

  it('turning off fails in the browser and on the server: says so, stays on, and works when tried again', async () => {
    const browser = fakePushBrowser()
    await open()
    fireEvent.click(toggle('This browser'))
    await waitFor(() => expect(value('Status')).toBe('Subscribed'))
    browser.state.failUnsubscribe = true
    h.rpc.mockResolvedValue({ error: { message: 'Failed to fetch' } })
    fireEvent.click(toggle('This browser'))
    expect(await screen.findByText('Notifications could not be turned off in this browser')).toBeInTheDocument()
    expect(value('Status')).toBe('Still subscribed')
    expect(toggle('This browser')).toBeChecked()
    expect(h.toast.error).toHaveBeenCalledWith('Notifications could not be turned off. Please try again.')
    browser.state.failUnsubscribe = false
    fireEvent.click(toggle('This browser'))
    await waitFor(() => expect(value('Status')).toBe('Not subscribed'))
    expect(toggle('This browser')).not.toBeChecked()
  })

  it('blocked: explains the way back, and cannot be switched here', async () => {
    fakePushBrowser({ permission: 'denied' })
    await open()
    expect(value('Browser permission')).toBe('Blocked')
    expect(screen.getByText('Notifications are blocked for RetroNot')).toBeInTheDocument()
    expect(toggle('This browser')).toBeDisabled()
  })

  it('unanswered: says where to look, and notices when it is allowed there', async () => {
    const browser = fakePushBrowser({ answer: 'default' })
    await open()
    fireEvent.click(toggle('This browser'))
    expect(await screen.findByText('Your browser has not allowed notifications yet')).toBeInTheDocument()
    expect(toggle('This browser')).not.toBeChecked()
    act(() => browser.decide('granted'))
    await waitFor(() => expect(value('Status')).toBe('Subscribed'))
    expect(screen.queryByText('Your browser has not allowed notifications yet')).toBeNull()
  })

  it('without push: says so; the choices of the account still work', async () => {
    noPushBrowser()
    await open()
    expect(value('Status')).toBe('Not supported')
    expect(screen.queryByText('Browser permission')).toBeNull()
    expect(toggle('Falcon')).toBeEnabled()
  })

  it('iPhone: explains the Home Screen', async () => {
    noPushBrowser()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15')
    await open()
    expect(screen.getByText('Add RetroNot to your Home Screen first')).toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it('teams: off and on for each, and all of them with the account', async () => {
    fakePushBrowser()
    await open()
    expect([toggle('Falcon'), toggle('Orion')].map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    fireEvent.click(toggle('Falcon'))
    fireEvent.click(toggle('Orion'))
    await settled()
    expect(h.writes).toEqual([
      ['team_notification_mutes', 'insert', { user_id: 'ana', team_id: 't1' }], ['team_notification_mutes', 'delete', ['ana', 't2']],
    ])
    fireEvent.click(toggle('New retrospectives'))
    await settled()
    expect(h.writes.at(-1)).toEqual(['notification_settings', 'upsert', { user_id: 'ana', enabled: false }])
    expect(toggle('Orion')).toBeDisabled()
    expect(toggle('Orion')).toHaveAttribute('aria-checked', 'false')
  })

  it('goes back when a choice was not saved', async () => {
    fakePushBrowser()
    h.failWrite = true
    await open()
    fireEvent.click(toggle('Falcon'))
    fireEvent.click(toggle('New retrospectives'))
    await settled()
    expect(h.toast.error).toHaveBeenCalledTimes(2)
    expect(toggle('Falcon')).toHaveAttribute('aria-checked', 'true')
    expect(toggle('New retrospectives')).toHaveAttribute('aria-checked', 'true')
  })
})

describe('a message for the page in front', () => {
  const deliver = (worker: EventTarget, url: string) => {
    const port = { postMessage: vi.fn() }
    act(() => { worker.dispatchEvent(new MessageEvent('message', { data: { type: 'retronot:notification', message: { title: 'T', body: 'B', url, tag: 'retro-1' } }, ports: [port as unknown as MessagePort] })) })
    return port.postMessage
  }

  it('shows it, and tells the worker so', () => {
    const { worker } = fakePushBrowser()
    const { unmount } = render(<NotificationListener userId="ana" publicKey={PUBLIC_KEY} />)
    expect(deliver(worker, '/retro/1')).toHaveBeenCalledWith('shown')
    expect(h.toast).toHaveBeenCalledWith('T', expect.objectContaining({ id: 'retro-1', description: 'B' }))
    unmount()
    expect(deliver(worker, '/retro/1')).not.toHaveBeenCalled()
  })

  it('says nothing to somebody who is in that retro', () => {
    const { worker } = fakePushBrowser()
    history.pushState(null, '', '/retro/1/lobby')
    render(<NotificationListener userId="ana" publicKey={PUBLIC_KEY} />)
    expect(deliver(worker, '/retro/1')).toHaveBeenCalledWith('shown')
    expect(h.toast).not.toHaveBeenCalled()
    history.pushState(null, '', '/')
  })

  it('does nothing in a browser without workers', () => {
    noPushBrowser()
    render(<NotificationListener userId="ana" publicKey={PUBLIC_KEY} />)
  })
})
