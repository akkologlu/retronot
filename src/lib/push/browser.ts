import { createClient } from '@/lib/supabase/client'
import { withTimeout } from '@/lib/with-timeout'

/**
 * Notifications in this browser. A browser has one push subscription, which belongs
 * to the account that turned it on here; whether that was the case is remembered
 * per account, so that it comes back after signing in again.
 */
export type DeviceStatus =
  | 'unsupported'
  /** iPhone or iPad: works once the site is on the Home Screen. */
  | 'needs-install'
  /** Blocked in the browser; only the person can change that, in the browser. */
  | 'blocked'
  | 'off'
  /** Turned on here, but the browser has no answer to its question yet. */
  | 'unanswered'
  | 'on'
  /** Turned on here, but the subscription could not be renewed or saved. */
  | 'unconfirmed'
  /** Turned off here, or left by another account, but neither the browser nor the server could end it. */
  | 'not-removed'

// The first subscription of a new Chrome profile took more than 15 seconds.
const STEP_MS = 45_000
const RELEASE_MS = 3_000

const isSupported = () =>
  window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** iPads say they are Macs; those have no touch screen. */
export const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

// What somebody chose in this browser ---------------------------------------

const choiceKey = (userId: string) => `retronot-notifications:${userId}`

export function getChoice(userId: string): 'on' | 'off' | null {
  try {
    const value = localStorage.getItem(choiceKey(userId))
    return value === 'on' || value === 'off' ? value : null
  } catch {
    return null
  }
}

export function setChoice(userId: string, choice: 'on' | 'off') {
  try {
    localStorage.setItem(choiceKey(userId), choice)
  } catch {
    // Storage is blocked: it holds until the page is left.
  }
}

// The subscription ----------------------------------------------------------

const toBase64Url = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const toBytes = (base64Url: string) =>
  Uint8Array.from(atob(base64Url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!isSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration('/')
  return (await registration?.pushManager.getSubscription()) ?? null
}

async function subscribe(publicKey: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
  const { pushManager } = await navigator.serviceWorker.ready
  const existing = await pushManager.getSubscription()
  if (existing) {
    const key = existing.options.applicationServerKey
    if (key && toBase64Url(key) === publicKey) return existing
    // Made with a key the server does not use any more.
    await existing.unsubscribe()
  }
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) })
}

async function save(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON()
  const { error } = await createClient().rpc('save_push_subscription', {
    p_endpoint: endpoint ?? '',
    p_p256dh: keys?.p256dh ?? '',
    p_auth: keys?.auth ?? '',
  })
  if (error) throw new Error('The subscription was not saved')
}

async function forget(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON()
  const { error } = await createClient().rpc('remove_push_subscription', {
    p_endpoint: endpoint ?? '',
    p_p256dh: keys?.p256dh ?? '',
    p_auth: keys?.auth ?? '',
  })
  return !error
}

/** Asks the browser again: not every one answers unsubscribe() in the same way. */
async function unsubscribe(subscription: PushSubscription) {
  await subscription.unsubscribe()
  return (await currentSubscription()) === null
}

/**
 * Ends a subscription, and tells whether that worked. Either half is enough: a browser
 * without a subscription and one the server does not know both stay silent.
 */
async function drop(subscription: PushSubscription): Promise<boolean> {
  const halves = await Promise.allSettled([
    withTimeout(forget(subscription), STEP_MS),
    withTimeout(unsubscribe(subscription), STEP_MS),
  ])
  return halves.some((half) => half.status === 'fulfilled' && half.value)
}

// What the pages use --------------------------------------------------------

async function sync(userId: string, publicKey: string): Promise<DeviceStatus> {
  if (!isSupported()) return isIos() ? 'needs-install' : 'unsupported'
  let removed = true
  try {
    if (Notification.permission === 'granted' && getChoice(userId) === 'on') {
      await withTimeout(subscribe(publicKey).then(save), STEP_MS)
      return 'on'
    }
    // Turned off, or left here by somebody else who used this browser.
    const leftover = await currentSubscription()
    if (leftover) removed = await drop(leftover)
  } catch {
    if (getChoice(userId) === 'on') return 'unconfirmed'
  }
  if (Notification.permission === 'denied') return 'blocked'
  if (getChoice(userId) === 'on') return 'unanswered'
  return removed ? 'off' : 'not-removed'
}

let running: { userId: string; result: Promise<DeviceStatus> } | null = null

/**
 * Brings this browser in line with what this account chose here, and tells the
 * state. Several parts of a page ask at once; they share one answer.
 */
export function syncDevice(userId: string, publicKey: string): Promise<DeviceStatus> {
  if (running?.userId === userId) return running.result
  const result = sync(userId, publicKey).finally(() => {
    if (running?.result === result) running = null
  })
  running = { userId, result }
  return result
}

/** Allowed or blocked in the browser while the page is open. Returns how to stop listening. */
export function onPermissionChange(changed: () => void): () => void {
  let status: PermissionStatus | null = null
  let stopped = false
  // Safari does not know the name.
  navigator.permissions
    ?.query({ name: 'notifications' })
    .then((result) => {
      if (stopped) return
      status = result
      status.addEventListener('change', changed)
    })
    .catch(() => {})
  return () => {
    stopped = true
    status?.removeEventListener('change', changed)
  }
}

/**
 * Asks for the permission, so it has to be called directly from a click. "unanswered":
 * the question of the browser was closed, or hardly to be seen. Edge shows only a bell
 * next to the address and gives up after a few seconds, but the bell stays and still
 * works. The choice is kept, so notifications start as soon as it is allowed there.
 * `onAnswered` is called before the subscription, which can take a while.
 */
export async function enableDevice(userId: string, publicKey: string, onAnswered?: () => void): Promise<DeviceStatus> {
  if (!isSupported()) return isIos() ? 'needs-install' : 'unsupported'
  const permission = await Notification.requestPermission()
  onAnswered?.()
  if (permission === 'denied') return 'blocked'
  if (permission !== 'granted') {
    setChoice(userId, 'on')
    return 'unanswered'
  }
  // One that started before this choice would answer for the time before it.
  await running?.result
  setChoice(userId, 'on')
  return syncDevice(userId, publicKey)
}

/** "not-removed": still on. The choice is kept, so every page tries again. */
export async function disableDevice(userId: string): Promise<DeviceStatus> {
  setChoice(userId, 'off')
  // One that started before this choice could still save the subscription.
  await running?.result
  const subscription = await currentSubscription()
  const removed = !subscription || (await drop(subscription))
  if (Notification.permission === 'denied') return 'blocked'
  return removed ? 'off' : 'not-removed'
}

/** Before signing out. The choice stays, so signing in again brings notifications back. */
export async function releaseDevice(): Promise<void> {
  try {
    await withTimeout(
      currentSubscription().then((subscription) => subscription && drop(subscription)),
      RELEASE_MS,
    )
  } catch {
    // Signing out goes on. The server sends nothing to a login that has ended.
  }
}

export const deviceEndpoint = async () => (await currentSubscription())?.endpoint ?? null
