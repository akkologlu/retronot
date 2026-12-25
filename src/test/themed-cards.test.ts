/** Reading cards with their designs, and what happens when the database does not know them. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let read: typeof import('@/lib/board-cards').readThemedCards
beforeEach(async () => { vi.useFakeTimers(); vi.resetModules(); read = (await import('@/lib/board-cards')).readThemedCards })
afterEach(() => { vi.useRealTimers() })
const answers = (code?: string) => vi.fn(async (name: string) => ({ data: name, error: name === 'board_cards_themed' && code ? { code } : null }))

it('asks for the designs, and takes an ordinary error as the answer', async () => {
  const ok = answers(); expect((await read(ok)).data).toBe('board_cards_themed'); expect(ok).toHaveBeenCalledTimes(1)
  const refused = answers('57014'); expect((await read(refused)).error).toEqual({ code: '57014' }); expect(refused).toHaveBeenCalledTimes(1)
})
it.each(['PGRST202', '42883'])('reads the cards without them when the function is not there (%s), and asks again after a minute', async (code) => {
  const ask = answers(code); expect(await read(ask)).toEqual({ data: 'board_cards', error: null }); expect(ask).toHaveBeenCalledTimes(2)
  await read(ask); expect(ask).toHaveBeenCalledTimes(3); vi.advanceTimersByTime(60_000); await read(ask); expect(ask).toHaveBeenCalledTimes(5)
})
