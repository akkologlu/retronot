'use client'

import { useEffect } from 'react'
import { toast } from 'sonner'
import { onPermissionChange, syncDevice } from '@/lib/push/browser'
import type { PushMessage } from '@/lib/push/send'

const VISIBLE_MS = 30_000
/** Also the id of the message, so that it is there once. */
export const NOTIFICATIONS_ON = 'Notifications are on for this browser'

/** Renews the subscription of this browser, and shows a notification inside the page while it is in front (public/sw.js). */
export function NotificationListener({ userId, publicKey }: { userId: string; publicKey: string }) {
  useEffect(() => {
    void syncDevice(userId, publicKey)
    // Allowed at the bell next to the address, after the question in the page was answered.
    return onPermissionChange(async () => {
      if ((await syncDevice(userId, publicKey)) === 'on') toast.success(NOTIFICATIONS_ON, { id: NOTIFICATIONS_ON })
    })
  }, [userId, publicKey])

  useEffect(() => {
    const worker = navigator.serviceWorker
    if (!worker) return
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'retronot:notification') return
      const { title, body, url, tag } = event.data.message as PushMessage
      event.ports[0]?.postMessage('shown')
      // Already in this retro.
      if (location.pathname === url || location.pathname.startsWith(`${url}/`)) return
      toast(title, {
        id: tag,
        description: body,
        duration: VISIBLE_MS,
        closeButton: true,
        // A full page load: this page may itself be a retro.
        action: { label: 'Open', onClick: () => location.assign(url) },
      })
    }
    worker.addEventListener('message', onMessage)
    return () => worker.removeEventListener('message', onMessage)
  }, [])

  return null
}
