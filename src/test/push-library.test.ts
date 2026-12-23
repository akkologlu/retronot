// @vitest-environment node
/** sendPush() with the real web-push library; only the network is replaced. What is sent is opened as the browser would. */
import { execFileSync } from 'node:child_process'
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { afterEach, expect, it, vi } from 'vitest'
import { generateVAPIDKeys } from 'web-push'
import { sendPush } from '@/lib/push/send'

afterEach(() => vi.restoreAllMocks())

it('sends one encrypted request that only this browser can read, signed with the key of this server', async () => {
  const browser = createECDH('prime256v1')
  const p256dh = browser.generateKeys()
  const auth = randomBytes(16)
  const sent: { options: https.RequestOptions; body: Buffer }[] = []
  vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions, answer: (r: EventEmitter) => void) => {
    const request = Object.assign(new EventEmitter(), {
      write: (body: Buffer) => sent.push({ options, body }),
      end: () => {
        const response = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} })
        answer(response)
        response.emit('end')
      },
    })
    return request
  }) as never)

  const { publicKey, privateKey } = generateVAPIDKeys()
  const message = { title: 'T', body: 'Ayşe started Sprint 24.', url: '/retro/1', tag: 'retro-3f2b9c1a-0000-4000-8000-000000000001' }
  const outcome = await sendPush(
    { publicKey, privateKey, subject: 'https://www.example.test', senderSecret: 'not part of it' },
    [{ id: 'd1', endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') }],
    message,
  )
  expect(outcome).toEqual({ sent: 1, gone: [], failed: {} })
  expect(sent).toHaveLength(1)
  const [{ options, body }] = sent
  expect(options).toMatchObject({ hostname: 'fcm.googleapis.com', path: '/fcm/send/abc', method: 'POST', timeout: 8000 })
  const headers = options.headers as Record<string, string>
  expect(headers).toMatchObject({ TTL: 900, Urgency: 'high', Topic: expect.stringMatching(/^[0-9a-f]{32}$/) })
  // The push service can read these and the address, so nothing about the retro is in them.
  expect(JSON.stringify(headers).replace(/-/g, '')).not.toContain('3f2b9c1a00004000')
  expect(headers.Authorization).toContain(`k=${publicKey}`)
  const claims = JSON.parse(Buffer.from(/t=[^.]+\.([^.]+)/.exec(headers.Authorization)![1], 'base64url').toString())
  expect(claims).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'https://www.example.test' })
  expect(body.includes('Sprint')).toBe(false)

  // RFC 8291
  const salt = body.subarray(0, 16)
  const sender = body.subarray(21, 21 + body[20])
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, sender])
  const secret = Buffer.from(hkdfSync('sha256', browser.computeSecret(sender), auth, info, 32))
  const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12))
  const cipher = body.subarray(21 + body[20])
  const open = createDecipheriv('aes-128-gcm', key, nonce).setAuthTag(cipher.subarray(-16))
  const text = Buffer.concat([open.update(cipher.subarray(0, -16)), open.final()])
  expect(JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString())).toEqual(message)
})

it('the key script prints variables this application accepts, and SQL with the hash only', async () => {
  const text = execFileSync(process.execPath, ['scripts/push-keys.mjs'], { encoding: 'utf8' })
  const [variables, sql] = text.split('INSERT INTO')
  for (const [, name, value] of variables.matchAll(/^([A-Z_]+)=(\S+)$/gm)) vi.stubEnv(name, value)
  const { pushConfigProblems } = await import('@/lib/push/config')
  expect(pushConfigProblems()).toEqual([])
  expect(sql).toMatch(/VALUES \('[0-9a-f]{64}'\)/)
  expect(sql).not.toContain(process.env.PUSH_SENDER_SECRET!)
  vi.unstubAllEnvs()
})
