/** A long board shows its cards first and their reactions in turn, a few at a time. Synthetic data. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReactionsInTurn } from '@/components/retro/engagement/card-reactions'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'

vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: vi.fn() }) }))

let come: (nodes: Element[], near?: boolean) => void, quiet: (() => void)[], watched: Set<Element>
beforeEach(() => {
  useEngagementStore.setState({ ...emptyEngagement, reactions: {}, reactionsOffered: true }, true)
  quiet = []; watched ??= new Set(); watched.clear()
  vi.stubGlobal('requestIdleCallback', (f: () => void) => quiet.push(f)); vi.stubGlobal('cancelIdleCallback', () => { quiet = [] })
})
class Observer {
  constructor(f: (e: unknown[]) => void) { come = (nodes, near = true) => act(() => f(nodes.map((target, i) => ({ target, isIntersecting: near, boundingClientRect: { top: nodes.length - i } })))) }
  observe(n: Element) { watched.add(n) } unobserve(n: Element) { watched.delete(n) } disconnect() {}
}
vi.stubGlobal('IntersectionObserver', Observer)
afterEach(() => { cleanup(); while (quiet.length) turn() })
const Board = ({ ids, moved = [] }: { ids: string[]; moved?: string[] }) => <><div>{ids.map((id) => <ReactionsInTurn key={id} cardId={id} />)}</div><p>{moved.map((id) => <ReactionsInTurn key={id} cardId={id} />)}</p></>
const drawn = () => screen.queryAllByTestId('card-reactions').length
const turn = () => act(() => quiet.splice(0).forEach((f) => f()))
const ids = Array.from({ length: 8 }, (_, i) => `c${i}`)

it('draws three at a time, only what is near, and leaves the rest waiting', () => {
  render(<Board ids={ids} />); expect(drawn()).toBe(0); expect(watched.size).toBe(8)
  come([...watched], false); turn(); expect(drawn()).toBe(0); expect(watched.size).toBe(8) // far below: it only says where they are
  come([...watched].slice(0, 5)); expect(drawn()).toBe(0)
  turn(); expect(drawn()).toBe(3); turn(); expect(drawn()).toBe(5); turn(); expect(drawn()).toBe(5); expect(watched.size).toBe(3)
  come([...watched]); turn(); expect(drawn()).toBe(8); expect(quiet).toHaveLength(0)
})
it('starts at the top, wherever a card is in the list', () => {
  const { container } = render(<Board ids={ids} />); come([...watched]); turn()
  // The observer above says that the last ones are the highest.
  expect([...container.querySelector('div')!.children].map((n) => n.getAttribute('data-testid') === 'card-reactions')).toEqual([...Array(5).fill(false), true, true, true])
})
it('keeps the turn of a card that moves into a group, and starts again on the next board', () => {
  const { rerender, unmount } = render(<Board ids={ids} />); come([...watched].slice(0, 3)); turn(); expect(drawn()).toBe(3)
  rerender(<Board ids={ids.slice(1)} moved={['c0']} />); expect(drawn()).toBe(3)
  unmount(); expect(watched.size).toBe(0); render(<Board ids={ids} />); expect(drawn()).toBe(0)
})
it('forgets a card that is gone before its turn', () => {
  const { rerender } = render(<Board ids={ids} />); come([...watched].slice(0, 2)); rerender(<Board ids={ids.slice(2)} />); turn(); expect(drawn()).toBe(0); expect(watched.size).toBe(6)
})
