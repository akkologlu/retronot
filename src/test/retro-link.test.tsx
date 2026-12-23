import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPENING_TIMEOUT_MS, RetroLink } from '@/components/retro/retro-link'
import { retroPath } from '@/lib/retro-path'

// Stands in for the router: a followed link is pending until `settle`.
const h = vi.hoisted(() => ({ navigations: [] as string[], prefetch: [] as unknown[], setters: new Set<(v: boolean) => void>(), toast: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: h.toast } }))
vi.mock('next/link', async () => {
  const { createContext, useContext, useEffect, useState } = await import('react')
  const Status = createContext(false)
  type Props = ComponentProps<'a'> & { href: string; prefetch?: boolean; onNavigate?: (e: { preventDefault: () => void }) => void }
  function Link({ href, prefetch, onNavigate, children, ...rest }: Props) {
    const [pending, setPending] = useState(false)
    useEffect(() => { h.setters.add(setPending); return () => { h.setters.delete(setPending) } }, [])
    h.prefetch.push(prefetch)
    return (
      <a {...rest} href={href} onClick={(e) => {
        if (e.ctrlKey) return
        e.preventDefault()
        let stopped = false
        onNavigate?.({ preventDefault: () => { stopped = true } })
        if (stopped) return
        h.navigations.push(href)
        h.setters.forEach((set) => set(false))
        setPending(true)
      }}>
        <Status.Provider value={pending}>{children}</Status.Provider>
      </a>
    )
  }
  return { default: Link, useLinkStatus: () => ({ pending: useContext(Status) }) }
})

const settle = () => act(() => h.setters.forEach((set) => set(false)))
const assign = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  h.navigations.length = 0
  h.prefetch.length = 0
  h.toast.mockClear()
  assign.mockClear()
  vi.stubGlobal('location', { assign })
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('retroPath', () => {
  it.each([['lobby', 'lobby'], ['review', 'board'], ['write', 'board'], ['group', 'board'], ['vote', 'board'], ['discuss', 'board'], ['summary', 'summary']])('%s is on /%s', (phase, page) =>
    expect(retroPath('r1', phase)).toBe(`/retro/r1/${page}`))
})

describe('RetroLink', () => {
  const link = () => screen.getByRole('link')

  it('leads straight to the page of the phase and is never loaded ahead of time', () => {
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    expect(link()).toHaveAttribute('href', '/retro/r1/board')
    expect(new Set(h.prefetch)).toEqual(new Set([false]))
  })

  it('says "Opening..." at once, in place of what it said', () => {
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    expect(link()).toHaveTextContent(/^Opening\.\.\.$/)
    expect(link().querySelector('.animate-spin')).toBeTruthy()
  })

  it('keeps the name of the retro where the whole row is the link', () => {
    render(<RetroLink retroId="r1" phase="write" feedback="append">Sprint 12</RetroLink>)
    fireEvent.click(link())
    expect(link()).toHaveTextContent('Sprint 12Opening...')
  })

  it('opens a retro once, however often and wherever it is clicked', () => {
    render(<><RetroLink retroId="r1" phase="write">Latest</RetroLink><RetroLink retroId="r1" phase="write">Resume</RetroLink></>)
    const [latest, resume] = screen.getAllByRole('link')
    fireEvent.click(latest)
    fireEvent.click(latest)
    fireEvent.click(resume)
    expect(h.navigations).toEqual(['/retro/r1/board'])
    expect(resume).toHaveTextContent('Resume')
  })

  it('lets somebody who picked the wrong retro pick another one', () => {
    render(<><RetroLink retroId="r1" phase="write">One</RetroLink><RetroLink retroId="r2" phase="lobby">Two</RetroLink></>)
    const [one, two] = screen.getAllByRole('link')
    fireEvent.click(one)
    fireEvent.click(two)
    expect(h.navigations).toEqual(['/retro/r1/board', '/retro/r2/lobby'])
    expect(one).toHaveTextContent('One')
    expect(two).toHaveTextContent('Opening...')
    fireEvent.click(two)
    expect(h.navigations).toHaveLength(2)
  })

  it('is itself again when the navigation ends without leaving the page', () => {
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    settle()
    expect(link()).toHaveTextContent('Resume')
    fireEvent.click(link())
    expect(h.navigations).toHaveLength(2)
    expect(h.toast).not.toHaveBeenCalled()
  })

  it('is itself again when nothing answers, and then loads the page without the router', () => {
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    act(() => { vi.advanceTimersByTime(OPENING_TIMEOUT_MS - 1) })
    expect(link()).toHaveTextContent('Opening...')
    act(() => { vi.advanceTimersByTime(1) })
    expect(link()).toHaveTextContent('Resume')
    expect(h.toast).toHaveBeenCalledTimes(1)

    fireEvent.click(link())
    expect(link()).toHaveTextContent('Opening...')
    fireEvent.click(link())
    expect(assign.mock.calls).toEqual([['/retro/r1/board']])
    act(() => { vi.advanceTimersByTime(OPENING_TIMEOUT_MS) })
    expect(link()).toHaveTextContent('Resume')
  })

  it('stays on the page and says why without a connection', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    expect(h.navigations).toEqual([])
    expect(link()).toHaveTextContent('Resume')
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('offline'))
  })

  it('leaves opening in a new tab to the browser', () => {
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link(), { ctrlKey: true })
    expect(link()).toHaveTextContent('Resume')
  })

  it('does not block the retro after the page was left', () => {
    const { unmount } = render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    unmount()
    render(<RetroLink retroId="r1" phase="write">Resume</RetroLink>)
    fireEvent.click(link())
    expect(h.navigations).toHaveLength(2)
  })
})
