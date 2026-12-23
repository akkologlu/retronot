// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { config } from '@/middleware'

const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path)

describe('which requests refresh the session', () => {
  it.each(['/sw.js', '/manifest.webmanifest', '/icons/icon-192.png', '/_next/static/x.js', '/favicon.ico'])('not %s', (path) => {
    expect(matches(path)).toBe(false)
  })
  it.each(['/', '/dashboard', '/settings', '/retro/1/board', '/sw.js/x', '/xsw.js', '/api/ai', '/manifest.webmanifest.x'])('%s', (path) => {
    expect(matches(path)).toBe(true)
  })
})
