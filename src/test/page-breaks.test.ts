/** Where the pages of the summary PDF end: nothing missing, nothing twice, cards in one piece. */
import { describe, expect, it } from 'vitest'
import { intoPages, type Block, type Piece } from '@/lib/page-breaks'
import { arrange, finenessFor } from '@/lib/summary-files'

const ROOM = 600, GAP = 10, NOTE = 20
const block = (height: number, parts: number[] = [], lines: number[] = []): Block => ({ height, parts, lines })
/** Text lines every 20 px. */
const lines = (height: number) => Array.from({ length: Math.ceil(height / 20) - 1 }, (_, i) => (i + 1) * 20)

function check(blocks: Block[], pages: Piece[][]) {
  const reached = blocks.map(() => 0)
  let at = 0
  pages.forEach((page, p) => {
    expect(page.length, `page ${p + 1} is not empty`).toBeGreaterThan(0)
    let used = 0
    page.forEach(({ block: b, from, to }, i) => {
      expect(b).toBeGreaterThanOrEqual(at); at = b // in their order
      expect(from).toBe(reached[b]); reached[b] = to // goes on where it stopped
      expect(to).toBeGreaterThan(from)
      used += (i ? GAP : 0) + to - from + (to < blocks[b].height ? NOTE : 0)
    })
    expect(used, `page ${p + 1} is not too full`).toBeLessThanOrEqual(ROOM)
  })
  expect(reached).toEqual(blocks.map((b) => b.height))
}
const run = (blocks: Block[]) => { const pages = intoPages(blocks, ROOM, GAP, NOTE); if (blocks.length) check(blocks, pages); return pages }

describe('pages', () => {
  it('nothing: one empty page', () => expect(run([])).toEqual([[]]))
  it('what fits stays on one page, to the last pixel', () => {
    expect(run([block(295), block(295)])).toHaveLength(1)
    expect(run([block(295), block(296)])).toHaveLength(2)
  })
  it('a block that fits on a page is never divided, whatever is above it', () => {
    const pages = run(Array.from({ length: 60 }, (_, i) => block(80 + (i * 137) % 520, [40], lines(600))))
    expect(pages.flat().every((p) => p.from === 0)).toBe(true)
  })
  it('a group taller than a page is divided between its cards', () => {
    const parts = [250, 500, 750, 1000, 1250]
    const cuts = run([block(100), block(1300, parts, lines(1300))]).flat().map((p) => p.to)
    expect(cuts.slice(1, -1).every((c) => parts.includes(c))).toBe(true)
  })
  it('a card taller than a page is divided between two lines', () => {
    const pages = run([block(3000, [2900], lines(3000))])
    expect(pages.length).toBeGreaterThanOrEqual(6)
    expect(pages.flat().slice(0, -1).every((p) => p.to % 20 === 0)).toBe(true)
  })
  it('a very tall card inside a group does not tear the cards around it', () => {
    const cuts = run([block(1500, [100, 1300, 1450], lines(1500))]).flat().map((p) => p.to)
    expect(cuts.some((c) => c > 1300 && c < 1450)).toBe(false)
  })
  it('a tall block does not begin with a scrap at the foot of a page', () => {
    expect(run([block(560), block(2000, [], lines(2000))])[0]).toHaveLength(1)
  })
  it('something that cannot be divided anywhere is still complete', () => { run([block(50), block(5000)]) })
  it('any mixture', () => {
    let seed = 7
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    for (let round = 0; round < 300; round++)
      run(Array.from({ length: 1 + next(30) }, () => {
        const height = 30 + next(next(4) ? 500 : 4000)
        return block(height, Array.from({ length: next(6) }, () => 1 + next(height - 1)).sort((a, b) => a - b), next(3) ? lines(height) : [])
      }))
  })
})

describe('places on the sheets', () => {
  const look = (...lengths: number[]) => arrange(lengths.map((n, i) => ({ name: 'ABCDEFGH'[i], pages: Array(n).fill(0) }))).map((s) => s.map((p) => (p ? p.column.name + p.page : '-')).join(' '))
  it('side by side, as on the page', () => {
    expect(look(1, 1, 1)).toEqual(['A0 B0 C0'])
    expect(look(3, 2, 3)).toEqual(['A0 B0 C0', 'A1 B1 C1', 'A2 - C2'])
    expect(look(1, 1, 1, 1, 1)).toEqual(['A0 B0 C0', 'D0 E0'])
  })
  it('one after the other, if that saves sheets', () => expect(look(1, 6, 1)).toEqual(['A0 B0 B1', 'B2 B3 B4', 'B5 C0']))
  it('every part once, in any case', () => {
    for (const lengths of [[1], [4, 1], [2, 9, 1, 1, 3], [25, 25, 25], [1, 1, 1, 7, 1, 2, 1]]) {
      const all = look(...lengths).join(' ').split(' ').filter((p) => p !== '-')
      expect(all.sort()).toEqual(lengths.flatMap((n, i) => Array.from({ length: n }, (_, p) => 'ABCDEFGH'[i] + p)).sort())
    }
  })
})

describe('the size of a picture', () => {
  it('a normal one is as fine as the screen', () => expect(finenessFor(1400, 900, 2)).toBe(2))
  it.each([[1700, 12_000, 3], [1000, 60_000, 1], [40_000, 900, 2]])('%i x %i on a screen of %i: not larger than a browser can draw', (w, h, wanted) => {
    const f = finenessFor(w, h, wanted)
    expect(w * h * f * f).toBeLessThanOrEqual(16_000_001)
    expect(Math.max(w, h) * f).toBeLessThanOrEqual(16_000)
  })
  it('does not fail for an empty one', () => expect(finenessFor(0, 0, 1)).toBe(1))
})
