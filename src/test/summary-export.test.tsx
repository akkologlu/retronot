/** The files that the summary makes are passed on: they must not say what the person who made them chose. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SummaryPage from '@/app/retro/[id]/summary/page'
import { useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'

const pictures = vi.hoisted((): string[] => [])
vi.mock('html-to-image', () => ({ toPng: async (node: HTMLElement) => { pictures.push(node.outerHTML); return 'data:image/png;base64,' } }))
vi.mock('jspdf', () => ({ default: class { addImage() {} save() {} } }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

beforeEach(() => {
  pictures.length = 0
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
