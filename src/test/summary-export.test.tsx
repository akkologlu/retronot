/** The files that the summary makes are passed on: they must not say what the person who made them chose. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SummaryPage from '@/app/retro/[id]/summary/page'
import { useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'

const pictures = vi.hoisted((): string[] => [])
const drawing = vi.hoisted((): { until?: Promise<void> } => ({}))
const file = vi.hoisted(() => ({ pages: 0, pageSize: [0, 0], drawn: [] as number[][] }))
vi.mock('html-to-image', () => {
  const take = (node: HTMLElement) => pictures.push(node.outerHTML)
  return {
    getFontEmbedCSS: async () => '',
    toPng: async (node: HTMLElement) => { take(node); await drawing.until; return 'data:image/png;base64,' },
    toCanvas: async (node: HTMLElement) => { take(node); await drawing.until; return { width: 1, height: 1, toDataURL: () => 'data:image/jpeg;base64,' } },
  }
})
vi.mock('jspdf', async (original) => {
  const { default: Real } = await original<typeof import('jspdf')>()
  return {
    default: class {
      internal
      constructor(options: object) {
        this.internal = new Real(options).internal
        const { pageSize } = this.internal
        Object.assign(file, { pages: 1, pageSize: [pageSize.getWidth(), pageSize.getHeight()], drawn: [] })
      }
      addPage() { file.pages++ }
      addImage(...[, , x, y, w, h]: [string, string, number, number, number, number]) { file.drawn.push([x + w, y + h]) }
      save() {}
    },
  }
})
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

beforeEach(() => {
  pictures.length = 0
  drawing.until = undefined
  // The next frames may come before React has drawn anything.
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { frame(0); return 0 })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const store = useRetroStore.getState()
  store.reset()
  store.setRetro({ id: 'r', name: 'R', team_id: 't', template_type: 'start-stop-continue', config: {}, phase: 'summary', created_by: 'm', moderator_id: 'm', created_at: '2026-01-01T00:00:00Z' } as never)
  store.setCards([{ id: 'c', retro_id: 'r', content: 'Shipped', column_name: 'Start', group_id: null, author_id: null, participant_id: null, created_at: '2026-01-01T00:00:00Z' }] as never)
  useEngagementStore.setState({ reactionsOffered: true, reactions: { c: { rev: 1, counts: { fire: 2 }, mine: ['fire'] } } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each(['Save as Image', 'Export PDF'])('%s: complete, and without a mark on the own reaction', async (name) => {
  render(<SummaryPage />)
  expect(screen.getByRole('img', { name: 'Fire: 2 people, including you' })).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  await waitFor(() => expect(pictures).toHaveLength(1))
  expect(pictures[0]).toContain('Fire: 2 people')
  expect(pictures[0]).not.toContain('including you')
  expect(pictures[0]).not.toContain('overflow-y-auto')
  await waitFor(() => expect(screen.getByRole('img', { name: 'Fire: 2 people, including you' })).toBeInTheDocument())
})

const custom = (cards: number) => {
  const store = useRetroStore.getState()
  store.setRetro({ ...store.retro, template_type: '11111111-1111-4111-8111-111111111111', config: { customColumns: ['Good', 'Bad'] } } as never)
  store.setCards(Array.from({ length: cards }, (_, i) => ({ id: `c${i}`, retro_id: 'r', content: `Text ${i}.`, column_name: i % 2 ? 'Bad' : 'Good', group_id: null, author_id: null, participant_id: null, created_at: '2026-01-01T00:00:00Z' })) as never)
}
it.each(['Save as Image', 'Export PDF'])('%s: has the cards of a custom template, each once', async (name) => {
  custom(5)
  render(<SummaryPage />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  await waitFor(() => expect(pictures.length).toBeGreaterThan(0))
  for (let i = 0; i < 5; i++) expect(pictures.join('').split(`Text ${i}.`)).toHaveLength(2)
})

it.each(['Save as Image', 'Export PDF'])('%s: has every kind of reaction, since nobody can open "+3" in a file', async (name) => {
  const counts = { thumbs_up: 1, heart: 1, joy: 1, wow: 1, sad: 1, fire: 2, clap: 1, rocket: 3 }
  useEngagementStore.setState({ reactions: { c: { rev: 1, counts, mine: [] } } })
  render(<SummaryPage />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  await waitFor(() => expect(pictures).toHaveLength(1))
  expect(pictures[0].match(/aria-label="[^"]+: \d+ (person|people)"/g)).toHaveLength(8)
})

it('PDF: a picture taller than wide is not cut', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2600)
  render(<SummaryPage />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export PDF' })) })
  await waitFor(() => expect(file.drawn.length).toBeGreaterThan(0))
  expect(file.drawn).toHaveLength(file.pages)
  for (const [right, bottom] of file.drawn) {
    expect(right).toBeLessThanOrEqual(file.pageSize[0] + 0.5)
    expect(bottom).toBeLessThanOrEqual(file.pageSize[1] + 0.5)
  }
})

it('PDF: the columns beyond the third go to a page of their own, and every page says which one it is', async () => {
  custom(8)
  useRetroStore.setState((s) => ({ retro: { ...s.retro, name: 'Sprint 42 – ĞÜŞİÖÇ', config: { customColumns: ['Good', 'Bad', 'Three', 'Four'] } } as never }))
  render(<SummaryPage />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export PDF' })) })
  await waitFor(() => expect(pictures).toHaveLength(2))
  expect(file.pages).toBe(2)
  expect(pictures[0]).toContain('Page 1 of 2')
  expect(pictures[1]).toContain('Page 2 of 2')
  expect(pictures[1]).toContain('Four')
  for (const p of pictures) expect(p).toContain('Sprint 42 – ĞÜŞİÖÇ')
  expect(document.querySelector('[data-testid=pdf-sheet]')).toBeNull() // cleaned up
})

const button = (name: string) => screen.getByRole('button', { name })
it.each([
  ['Export PDF', 'Exporting...', 'Save as Image'],
  ['Save as Image', 'Saving...', 'Export PDF'],
])('%s: says that it works, and nothing else can be started until it is done', async (name, busy, other) => {
  let finish = () => {}
  drawing.until = new Promise((resolve) => { finish = resolve })
  render(<SummaryPage />)
  fireEvent.click(button(name))
  expect(button(busy)).toBeDisabled()
  expect(button(busy)).toHaveAttribute('aria-busy', 'true')
  expect(button(other)).toBeDisabled()
  await waitFor(() => expect(pictures).toHaveLength(1))
  fireEvent.click(button(busy))
  fireEvent.click(button(other))
  await act(async () => { finish() })
  await waitFor(() => expect(button(name)).toBeEnabled())
  expect(button(name)).toHaveAttribute('aria-busy', 'false')
  expect(button(other)).toBeEnabled()
  expect(pictures).toHaveLength(1)
})

it.each([['Export PDF', 'Export PDF'], ['Save as Image', 'Save as Image'], ['Export PDF', 'Save as Image']])('%s and %s at the same moment: one file', async (first, second) => {
  await Promise.all([import('html-to-image'), import('jspdf')]) // so that a second one would get as far as drawing
  const failed = vi.spyOn(toast, 'error')
  render(<SummaryPage />)
  const [a, b] = [button(first), button(second)]
  await act(async () => { a.click(); b.click() }) // before React has drawn the first
  await waitFor(() => expect(button(first)).toBeEnabled())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
  expect(pictures).toHaveLength(1)
  expect(failed).not.toHaveBeenCalled()
})

it.each(['Export PDF', 'Save as Image'])('%s: can be tried again after a failure', async (name) => {
  drawing.until = Promise.reject(new Error('no memory'))
  render(<SummaryPage />)
  await act(async () => { fireEvent.click(button(name)) })
  await waitFor(() => expect(button(name)).toBeEnabled())
  drawing.until = undefined
  await act(async () => { fireEvent.click(button(name)) })
  await waitFor(() => expect(pictures).toHaveLength(2))
})
