// @vitest-environment node
/** public/sw.js as it is, in a stand-in for the browser's worker scope. */
import fs from 'node:fs'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SOURCE = fs.readFileSync('public/sw.js', 'utf8')
const RETRO = '/retro/3f2b9c1a-0000-4000-8000-000000000001'
const MESSAGE = { title: 'A new retrospective has started!', body: 'Ana started Sprint 24 in Falcon.', url: RETRO, tag: 'retro-1' }
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'

type Page = { url: string; focused: boolean; visibilityState: string; answers: boolean; focus: ReturnType<typeof vi.fn>; got: unknown[]; postMessage: (m: unknown, p: MessagePort[]) => void }
const page = (path: string, { focused = false, answers = true } = {}): Page => {
  const got: unknown[] = []
  return {
    url: `https://site.test${path}`, focused, visibilityState: focused ? 'visible' : 'hidden', answers, got, focus: vi.fn(async () => {}),
    postMessage: (message, [port]) => { got.push(message); if (answers) port.postMessage('shown') },
  }
}

function start(userAgent = CHROME) {
  const handlers: Record<string, (event: unknown) => void> = {}
  const scope = { pages: [] as Page[], shown: [] as [string, Record<string, unknown>][], openWindow: vi.fn(async () => {}) }
  const self = {
    navigator: { userAgent }, skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler },
    clients: { matchAll: async () => scope.pages, openWindow: scope.openWindow },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => { scope.shown.push([title, options]) } },
  }
  vm.runInNewContext(SOURCE, { self, MessageChannel, URL, setTimeout, clearTimeout })
  const fire = async (type: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve()
    handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => { work = p } })
    await work
  }
  return {
    ...scope, handlers, scope,
    push: (data: unknown) => fire('push', { data: data === undefined ? null : { json: () => (typeof data === 'string' ? JSON.parse(data) : data) } }),
    click: (url?: string) => { const close = vi.fn(); return fire('notificationclick', { notification: { close, data: url && { url } } }).then(() => close) },
  }
}

let channels: MessageChannel[] = []
const Original = globalThis.MessageChannel
beforeEach(() => {
  channels = []
  vi.stubGlobal('MessageChannel', class extends Original { constructor() { super(); channels.push(this) } })
})
afterEach(() => {
  channels.forEach(({ port1, port2 }) => { port1.close(); port2.close() })
  vi.unstubAllGlobals()
})

describe('a push', () => {
  it('without any page open: shows the notification of the system', async () => {
    const worker = start()
    await worker.push(MESSAGE)
    expect(worker.shown).toEqual([[MESSAGE.title, expect.objectContaining({ body: MESSAGE.body, tag: 'retro-1', data: { url: RETRO } })]])
  })

  it('with several tabs: only the one in front shows it, and the system does not', async () => {
    const worker = start()
    const [behind, front] = [page('/teams'), page('/dashboard', { focused: true })]
    worker.scope.pages.push(behind, front)
    await worker.push(MESSAGE)
    expect(front.got).toEqual([{ type: 'retronot:notification', message: MESSAGE }])
    expect(behind.got).toEqual([])
    expect(worker.shown).toEqual([])
  })

  it('with the site in the background: the system shows it, once', async () => {
    const worker = start()
    worker.scope.pages.push(page('/dashboard'), page('/teams'))
    await worker.push(MESSAGE)
    expect(worker.shown).toHaveLength(1)
  })

  it('when the page in front does not answer: the system shows it', async () => {
    const worker = start()
    worker.scope.pages.push(page('/privacy', { focused: true, answers: false }))
    await worker.push(MESSAGE)
    expect(worker.shown).toHaveLength(1)
  })

  it('Safari: always the system, or it takes the permission away', async () => {
    const worker = start(SAFARI)
    const front = page('/dashboard', { focused: true })
    worker.scope.pages.push(front)
    await worker.push(MESSAGE)
    expect(front.got).toEqual([])
    expect(worker.shown).toHaveLength(1)
  })

  it('Firefox shows it in the page like Chrome', async () => {
    const worker = start(FIREFOX)
    worker.scope.pages.push(page('/dashboard', { focused: true }))
    await worker.push(MESSAGE)
    expect(worker.shown).toEqual([])
  })

  it('a test is shown by the system even with the page in front', async () => {
    const worker = start()
    worker.scope.pages.push(page('/settings', { focused: true }))
    await worker.push({ ...MESSAGE, url: '/settings', test: true })
    expect(worker.shown).toHaveLength(1)
  })

  it.each([
    ['nothing', undefined], ['no JSON', '{'], ['null', 'null'], ['another site', { ...MESSAGE, url: 'https://evil.test/' }],
    ['a protocol-relative address', { ...MESSAGE, url: '//evil.test' }], ['a script', { ...MESSAGE, url: 'javascript:alert(1)' }],
    ['a path out of a retro', { ...MESSAGE, url: `${RETRO}/../../x` }],
  ])('with %s in it: shows something harmless that opens the dashboard', async (_what, data) => {
    const worker = start()
    await worker.push(data)
    expect(worker.shown).toEqual([['RetroNot', expect.objectContaining({ data: { url: '/dashboard' } })]])
  })
})

describe('a click', () => {
  it('opens the retro in a new tab and leaves the others alone', async () => {
    const worker = start()
    const other = page('/retro/99999999-0000-4000-8000-000000000001/board', { focused: true })
    worker.scope.pages.push(other)
    expect(await worker.click(RETRO)).toHaveBeenCalled()
    expect(worker.openWindow).toHaveBeenCalledWith(RETRO)
    expect(other.focus).not.toHaveBeenCalled()
  })

  it('goes to the tab that has this retro open already', async () => {
    const worker = start()
    const same = page(`${RETRO}/lobby`)
    worker.scope.pages.push(page('/dashboard'), same)
    await worker.click(RETRO)
    expect(same.focus).toHaveBeenCalled()
    expect(worker.openWindow).not.toHaveBeenCalled()
  })

  it('opens a new tab when that one cannot come to the front', async () => {
    const worker = start()
    const same = page(`${RETRO}/lobby`)
    same.focus.mockRejectedValue(new Error('not allowed'))
    worker.scope.pages.push(same)
    await worker.click(RETRO)
    expect(worker.openWindow).toHaveBeenCalledWith(RETRO)
  })
})

it('has no part in loading pages: no fetch handler, no cache', () => {
  expect(Object.keys(start().handlers).sort()).toEqual(['install', 'notificationclick', 'push'])
  expect(SOURCE).not.toMatch(/caches|importScripts/)
})
