/** Notifications of one browser: turning on and off, coming back after a login, and changing accounts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { disableDevice, enableDevice, getChoice, releaseDevice, setChoice, syncDevice } from '@/lib/push/browser'
import { fakePushBrowser, noPushBrowser, PUBLIC_KEY } from './helpers/fake-push'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: h.rpc }) }))

const calls = () => h.rpc.mock.calls.map(([name, args]) => [name, (args as { p_endpoint: string }).p_endpoint.split('/').pop()])

beforeEach(() => {
  localStorage.clear()
  h.rpc.mockReset().mockResolvedValue({ error: null })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('turning on', () => {
  it('granted: subscribes, saves and remembers it for this account', async () => {
    const browser = fakePushBrowser()
    expect(await enableDevice('ana', PUBLIC_KEY)).toBe('on')
    expect(calls()).toEqual([['save_push_subscription', 'browser-1']])
    expect(browser.pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
    expect([getChoice('ana'), getChoice('ben')]).toEqual(['on', null])
  })

  it.each([['denied', 'blocked', null], ['default', 'unanswered', 'on']] as const)('answered with "%s": %s, nothing is saved', async (answer, status, choice) => {
    const browser = fakePushBrowser({ answer })
    expect(await enableDevice('ana', PUBLIC_KEY)).toBe(status)
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalled()
    expect(getChoice('ana')).toBe(choice)
  })

  it('allowed later, at the bell of the browser: starts without another question', async () => {
    const browser = fakePushBrowser({ answer: 'default' })
    await enableDevice('ana', PUBLIC_KEY)
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('unanswered')
    expect(await syncDevice('ben', PUBLIC_KEY)).toBe('off')
    browser.state.permission = 'granted'
    expect(await syncDevice('ben', PUBLIC_KEY)).toBe('off')
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('on')
    expect(browser.requestPermission).toHaveBeenCalledTimes(1)
  })

  it('says so when the push service or the database fails, and comes back on the next page', async () => {
    const browser = fakePushBrowser()
    browser.state.failSubscribe = true
    expect(await enableDevice('ana', PUBLIC_KEY)).toBe('unconfirmed')
    browser.state.failSubscribe = false
    h.rpc.mockResolvedValueOnce({ error: { message: 'x' } })
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('unconfirmed')
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('on')
  })
})

describe('on every page', () => {
  it('never asks for the permission by itself, and leaves a browser without a choice alone', async () => {
    const browser = fakePushBrowser()
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('off')
    expect(browser.requestPermission).not.toHaveBeenCalled()
    expect(browser.worker.register).not.toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('several parts of a page share one request', async () => {
    fakePushBrowser({ permission: 'granted' }).leave()
    setChoice('ana', 'on')
    await Promise.all([syncDevice('ana', PUBLIC_KEY), syncDevice('ana', PUBLIC_KEY)])
    expect(h.rpc).toHaveBeenCalledTimes(1)
  })

  it('makes a new subscription when the key of the server has changed', async () => {
    const browser = fakePushBrowser({ permission: 'granted' })
    const old = browser.leave(`B${'o'.repeat(86)}`)
    setChoice('ana', 'on')
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('on')
    expect(old.unsubscribe).toHaveBeenCalled()
    expect(calls()).toEqual([['save_push_subscription', 'browser-2']])
  })

  it('blocked later in the browser: says so, and comes back when it is allowed again', async () => {
    const browser = fakePushBrowser({ permission: 'denied' })
    setChoice('ana', 'on')
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('blocked')
    browser.state.permission = 'granted'
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('on')
  })
})

describe('accounts', () => {
  it('somebody else on this browser does not inherit the notifications, and gets none without asking', async () => {
    const browser = fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    // Ana's login ended without signing out; Ben signs in.
    expect(await syncDevice('ben', PUBLIC_KEY)).toBe('off')
    expect(browser.state.subscription).toBeNull()
    expect(calls()).toEqual([['save_push_subscription', 'browser-1'], ['remove_push_subscription', 'browser-1']])
    // Ana comes back: nothing to turn on again.
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('on')
    expect(calls().at(-1)).toEqual(['save_push_subscription', 'browser-2'])
  })

  it('signing out ends the subscription and keeps the choice', async () => {
    const browser = fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    await releaseDevice()
    expect(browser.state.subscription).toBeNull()
    expect(calls().at(-1)).toEqual(['remove_push_subscription', 'browser-1'])
    expect(getChoice('ana')).toBe('on')
  })

  it('signing out never waits longer than three seconds, and never fails', async () => {
    const browser = fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    vi.useFakeTimers()
    h.rpc.mockReturnValue(new Promise(() => {}))
    browser.state.subscription!.unsubscribe = () => Promise.reject(new Error('offline'))
    const done = vi.fn()
    void releaseDevice().then(done)
    await vi.advanceTimersByTimeAsync(3000)
    expect(done).toHaveBeenCalled()
  })

  it('proves with the keys that it is this browser, also for the account that used it before', async () => {
    fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    await syncDevice('ben', PUBLIC_KEY)
    const [saved, removed] = h.rpc.mock.calls.map(([, args]) => args)
    expect(removed).toEqual(saved)
    expect(removed).toEqual({ p_endpoint: expect.any(String), p_p256dh: expect.stringMatching(/^.{87}$/), p_auth: expect.stringMatching(/^.{22}$/) })
  })

  it('turning off is remembered', async () => {
    const browser = fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    expect(await disableDevice('ana')).toBe('off')
    expect(browser.state.subscription).toBeNull()
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('off')
  })
})

describe('turning off when something fails', () => {
  // supabase-js answers with an error; it does not throw.
  const failServer = () => h.rpc.mockResolvedValue({ error: { message: 'Failed to fetch' } })
  const on = async () => {
    const browser = fakePushBrowser()
    await enableDevice('ana', PUBLIC_KEY)
    return browser
  }

  it.each([
    ['only the server', true, false, 'off'],
    ['only the browser', false, true, 'off'],
    ['both', true, true, 'not-removed'],
  ] as const)('%s fails', async (_what, server, unsubscribe, status) => {
    const browser = await on()
    if (server) failServer()
    browser.state.failUnsubscribe = unsubscribe
    expect(await disableDevice('ana')).toBe(status)
  })

  it('a browser that says "done" but keeps the subscription does not count as done', async () => {
    const browser = await on()
    failServer()
    browser.state.subscription!.unsubscribe = async () => true
    expect(await disableDevice('ana')).toBe('not-removed')
  })

  it('no answer from either: not done, instead of waiting forever', async () => {
    const browser = await on()
    vi.useFakeTimers()
    h.rpc.mockReturnValue(new Promise(() => {}))
    browser.state.subscription!.unsubscribe = () => new Promise(() => {})
    const result = disableDevice('ana')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(await result).toBe('not-removed')
  })

  it('the next page still says so, tries again, and is done once one half works', async () => {
    const browser = await on()
    failServer()
    browser.state.failUnsubscribe = true
    await disableDevice('ana')
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('not-removed')
    expect(await syncDevice('ben', PUBLIC_KEY)).toBe('not-removed')
    browser.state.failUnsubscribe = false
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('off')
    expect(browser.state.subscription).toBeNull()
  })

  it('a renewal that is still running does not bring it back', async () => {
    const browser = await on()
    let answer!: (result: object) => void
    h.rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const renewal = syncDevice('ana', PUBLIC_KEY)
    const result = disableDevice('ana')
    answer({ error: null })
    await renewal
    expect(await result).toBe('off')
    expect(calls().at(-1)![0]).toBe('remove_push_subscription')
    expect(browser.state.subscription).toBeNull()
  })
})

describe('browsers without push', () => {
  beforeEach(noPushBrowser)

  it('says that it is not supported, and signing out works', async () => {
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('unsupported')
    expect(await enableDevice('ana', PUBLIC_KEY)).toBe('unsupported')
    await releaseDevice()
  })

  it.each([
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 5],
    ['iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5],
  ])('%s: has to be on the Home Screen first', async (_name, userAgent, maxTouchPoints) => {
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints })
    expect(await syncDevice('ana', PUBLIC_KEY)).toBe('needs-install')
  })
})
