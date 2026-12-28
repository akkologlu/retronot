/** Reading cards with their designs, and what happens when the database does not know them. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const ALL = ['board_cards_styled', 'board_cards_themed', 'board_cards']

let read: typeof import('@/lib/board-cards').readThemedCards
beforeEach(async () => { vi.useFakeTimers(); vi.resetModules(); read = (await import('@/lib/board-cards')).readThemedCards })
afterEach(() => { vi.useRealTimers() })
/** `missing`: so many of them, the newest first, answer with this error. */
const answers = (code?: string, missing = 1) => vi.fn(async (name: string) => ({ data: name, error: ALL.indexOf(name) < missing && code ? { code } : null }))

it('asks for the designs, and takes an ordinary error as the answer', async () => {
  const ok = answers(); expect((await read(ok)).data).toBe('board_cards_styled'); expect(ok).toHaveBeenCalledTimes(1)
  const refused = answers('57014'); expect((await read(refused)).error).toEqual({ code: '57014' }); expect(refused).toHaveBeenCalledTimes(1)
})
it.each(['PGRST202', '42883'])('reads the cards without them when the function is not there (%s), and asks again after a minute', async (code) => {
  const ask = answers(code, 2); expect(await read(ask)).toEqual({ data: 'board_cards', error: null }); expect(ask).toHaveBeenCalledTimes(3)
  await read(ask); expect(ask).toHaveBeenCalledTimes(4); vi.advanceTimersByTime(60_000); await read(ask); expect(ask).toHaveBeenCalledTimes(7)
})
it('with the designs but without the other looks (086), reads them as before it', async () => {
  const ask = answers('PGRST202'); expect((await read(ask)).data).toBe('board_cards_themed'); expect(ask).toHaveBeenCalledTimes(2)
  await read(ask); expect(ask).toHaveBeenCalledTimes(3)
})
