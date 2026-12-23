import { vi } from 'vitest'

export const PUBLIC_KEY = `B${'k'.repeat(86)}`

const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** The push support of a browser: one subscription, which it keeps until somebody unsubscribes. */
export function fakePushBrowser({ permission = 'default' as NotificationPermission, answer = 'granted' as NotificationPermission } = {}) {
  const state = {
    permission,
    answer,
    made: 0,
    subscription: null as null | { endpoint: string; options: object; unsubscribe: () => Promise<boolean>; toJSON: () => object },
    failSubscribe: false,
    failUnsubscribe: false,
  }
  const create = (key: Uint8Array) => {
    const endpoint = `https://fcm.googleapis.com/fcm/send/browser-${++state.made}`
    state.subscription = {
      endpoint,
      options: { applicationServerKey: key.buffer },
      unsubscribe: vi.fn(async () => {
        if (state.failUnsubscribe) throw new DOMException('push service error', 'AbortError')
        state.subscription = null
        return true
      }),
      toJSON: () => ({ endpoint, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }),
    }
    return state.subscription
  }
  const pushManager = {
    getSubscription: async () => state.subscription,
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      if (state.failSubscribe) throw new DOMException('push service error', 'AbortError')
      return create(applicationServerKey)
    }),
  }
  let registration: object | undefined
  const worker = Object.assign(new EventTarget(), {
    register: vi.fn(async () => (registration = { pushManager })),
    getRegistration: async () => registration,
    get ready() { return Promise.resolve({ pushManager }) },
  })
  const requestPermission = vi.fn(async () => (state.permission = state.answer))
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { get permission() { return state.permission }, requestPermission })
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true })
  const status = new EventTarget()
  Object.defineProperty(navigator, 'permissions', { value: { query: async () => status }, configurable: true })
  return {
    state, pushManager, worker, requestPermission,
    /** Allowed or blocked in the browser itself, like at the bell next to the address. */
    decide: (next: NotificationPermission) => { state.permission = next; status.dispatchEvent(new Event('change')) },
    /** As if somebody had turned notifications on here before. */
    leave: (key = PUBLIC_KEY) => { registration = { pushManager }; return create(toBytes(key)) },
  }
}

export function noPushBrowser() {
  vi.unstubAllGlobals()
  vi.stubGlobal('isSecureContext', true)
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(navigator, 'permissions')
}
