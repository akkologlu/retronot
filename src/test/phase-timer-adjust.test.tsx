/** CR-04: the moderator's timer change names the visit it was made in, and a lost connection does not lock the form. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PhaseTimer from '@/components/retro/phase-timer'

const h = vi.hoisted(() => ({ adjust: vi.fn(), toast: vi.fn() }))
vi.mock('@/app/actions/retro', () => ({ adjustPhaseTimer: h.adjust }))
vi.mock('sonner', () => ({ toast: { error: h.toast, info: vi.fn(), dismiss: vi.fn() } }))

const START = new Date(Date.now() - 60_000).toISOString()
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  h.adjust.mockReset()
  h.toast.mockReset()
  render(<PhaseTimer durationMinutes={10} startedAt={START} isHost retroId="r1" phase="write" />)
  fireEvent.click(screen.getByRole('button'))
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const apply = () => act(async () => { fireEvent.click(screen.getAllByRole('button').at(-1)!) })

it('names the visit', async () => {
  h.adjust.mockResolvedValue({ success: true })
  await apply()
  expect(h.adjust).toHaveBeenCalledExactlyOnceWith('r1', 7, START)
  expect(h.toast).not.toHaveBeenCalled()
})
it('can be used again after a lost connection', async () => {
  h.adjust.mockRejectedValue(new TypeError('Failed to fetch'))
  await apply()
  expect(h.toast).toHaveBeenCalledOnce()
  expect((screen.getByText('+1m') as HTMLButtonElement).disabled).toBe(false)
})
