/**
 * Opening a retro makes a member of the team a participant, so its page is
 * loaded when somebody opens it, and not ahead of time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const files = (fs.readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.includes('test'))
const source = (f: string) => fs.readFileSync(path.join('src', f), 'utf8')
const all = (pattern: RegExp) => files.flatMap((f) => [...source(f).matchAll(pattern)].map((m) => [f, m[0]]))

describe('links to a retro', () => {
  it('go through RetroLink, on the dashboard and on the team pages', () => {
    expect(all(/<RetroLink\b/g).length).toBeGreaterThanOrEqual(5)
    expect(all(/<Link\b[^>]*?href=\{?[`'"]\/retro\/[^>]*>/g)).toEqual([])
  })
  it('are not loaded before somebody follows them', () => {
    const link = /<Link\b[\s\S]*?prefetch=\{(\w+)\}/.exec(source('components/retro/retro-link.tsx'))
    expect(link?.[1]).toBe('false')
  })
  it('are not loaded ahead of time by the router either', () => expect(all(/router\.prefetch\(/g)).toEqual([]))
})
