/**
 * Opening a retro makes a member of the team a participant, so its page is
 * loaded when somebody opens it, and not ahead of time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const files = (fs.readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.includes('test'))
const links = files.flatMap((f) =>
  [...fs.readFileSync(path.join('src', f), 'utf8').matchAll(/<Link\b[^>]*?href=\{`\/retro\/\$\{[^`]*`\}[^>]*>/g)].map((m) => [f, m[0]]))

describe('links to a retro', () => {
  it('are found', () => expect(links.length).toBeGreaterThanOrEqual(5))
  it.each(links)('are not loaded before somebody follows them: %s', (_file, link) => expect(link).toContain('prefetch={false}'))
})
