/*
 * Notifications, and nothing else. There is no fetch handler and no cache: pages
 * and answers of the site never pass through here.
 */
self.addEventListener('install', () => self.skipWaiting())

const PATHS = /^\/(settings|retro\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

function messageOf(event) {
  try {
    const message = event.data.json()
    if (typeof message.title === 'string' && typeof message.body === 'string' && PATHS.test(message.url)) return message
  } catch {
    // Falls through: a push has to show something.
  }
  return { title: 'RetroNot', body: 'There is something new for you.', url: '/dashboard', tag: 'retronot' }
}

// Safari, and every browser on iOS, takes the permission away after a few pushes
// without a system notification, also while the page is in front.
const ALWAYS_BY_THE_SYSTEM = /AppleWebKit/.test(self.navigator.userAgent) && !/Chrome\//.test(self.navigator.userAgent)

/** Asks a page to show the message. False when it does not answer, like a page without the listener. */
function shownBy(client, message) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timer = setTimeout(() => resolve(false), 1000)
    port1.onmessage = () => {
      clearTimeout(timer)
      resolve(true)
    }
    client.postMessage({ type: 'retronot:notification', message }, [port2])
  })
}

const pages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })

async function receive(message) {
  if (!message.test && !ALWAYS_BY_THE_SYSTEM) {
    const inFront = (await pages()).find((client) => client.focused && client.visibilityState === 'visible')
    if (inFront && (await shownBy(inFront, message))) return
  }
  await self.registration.showNotification(message.title, {
    body: message.body,
    tag: message.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: { url: message.url },
  })
}

self.addEventListener('push', (event) => event.waitUntil(receive(messageOf(event))))

async function open(path) {
  // A tab that shows this already comes to the front. Any other is left alone:
  // somebody may be writing there.
  const there = (await pages()).find((client) => {
    const { pathname } = new URL(client.url)
    return pathname === path || pathname.startsWith(`${path}/`)
  })
  if (there) {
    try {
      await there.focus()
      return
    } catch {
      // Not allowed or already closed.
    }
  }
  await self.clients.openWindow(path)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  // Signed out? The page of the retro sends to the login and back, and checks who may see it.
  event.waitUntil(open(event.notification.data?.url ?? '/dashboard'))
})
