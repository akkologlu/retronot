import { createHash } from 'node:crypto'
import { sendNotification } from 'web-push'
import type { PushConfig } from '@/lib/push/config'
import { isPushEndpoint } from '@/lib/push/endpoint'

/** A browser as the database hands it to the server. Never log one, or an error of web-push: it holds the address. */
export interface PushDevice {
  id: string
  endpoint: string
  p256dh: string
  auth: string
}

/** What public/sw.js receives. */
export interface PushMessage {
  title: string
  body: string
  /** A path of this site that sw.js knows. */
  url: string
  /** Messages with the same tag replace each other, so a repeated one is not shown twice. */
  tag: string
  /** Shown by the system even while the page is in front. */
  test?: boolean
}

export interface PushOutcome {
  sent: number
  /** Browsers that do not exist any more. */
  gone: string[]
  /** How often each kind of failure happened. */
  failed: Record<string, number>
}

// A message that could not be delivered by then is dropped: a retro that started
// long ago is no news.
const EXPIRES_AFTER_SECONDS = 15 * 60
const ANSWER_WITHIN_MS = 8_000
const AT_ONCE = 20
const RETRY_AFTER_MS = 1_000

const statusOf = (error: unknown) => {
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  return typeof status === 'number' ? status : null
}

export async function sendPush(config: PushConfig, devices: PushDevice[], message: PushMessage): Promise<PushOutcome> {
  const outcome: PushOutcome = { sent: 0, gone: [], failed: {} }
  const payload = JSON.stringify(message)
  // At the push service a newer message with the same topic replaces one that
  // still waits for the browser. It is sent unencrypted, so not the id of the retro
  // itself. At most 32 characters.
  const topic = createHash('sha256').update(message.tag).digest('hex').slice(0, 32)

  const deliver = async (device: PushDevice) => {
    await sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      {
        vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        TTL: EXPIRES_AFTER_SECONDS,
        urgency: 'high',
        topic,
        timeout: ANSWER_WITHIN_MS,
      },
    )
  }

  const send = async (device: PushDevice) => {
    if (!isPushEndpoint(device.endpoint)) {
      outcome.failed.address = (outcome.failed.address ?? 0) + 1
      return
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await deliver(device)
        outcome.sent++
        return
      } catch (error) {
        const status = statusOf(error)
        if (status === 404 || status === 410) {
          outcome.gone.push(device.id)
          return
        }
        const mayWorkNow = status === null || status === 429 || status >= 500
        if (!mayWorkNow || attempt === 2) {
          const kind = status === null ? 'no answer' : String(status)
          outcome.failed[kind] = (outcome.failed[kind] ?? 0) + 1
          return
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS))
      }
    }
  }

  const waiting = [...devices]
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => {
      for (let device = waiting.shift(); device; device = waiting.shift()) await send(device)
    }),
  )
  return outcome
}
